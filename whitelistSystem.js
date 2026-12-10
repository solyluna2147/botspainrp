// ==========================================
// MÓDULO INDEPENDIENTE: SISTEMA DE FORMULARIOS Y REVISIÓN DE WHITELIST (MULTI-SERVIDOR)
// ==========================================
// Sistema 100% separado y aislado por servidor (guildId):
// - Panel interactivo (!panel-wl / !panel-whitelist) exclusivo para usuarios con rol SIN WL.
// - Formulario modal de 5 preguntas oficiales de Whitelist.
// - Envío al canal de revisión con botones ✅ Aprobar / ❌ Denegar + Auditoría Anti-IA automática.
// - Al aprobar: quita rol SIN WL, añade rol WL, edita el mensaje a verde con todos los datos,
//   envía DM prémium con banner aprobado.png y publica anuncio oficial en #aprobados.
// - Al denegar: edita el mensaje a rojo con razón/nota privada, envía DM prémium con banner
//   denegado.png (sin revelar la nota privada) y publica anuncio oficial en #denegados.
// - Conectado en tiempo real (0ms) con el Monitor de Tickets (!panel-tickets):
//   WL abiertas (pendientes), WL aprobadas, WL denegadas y total enviadas.

const mongoose = require('mongoose');
const {
    EmbedBuilder,
    ActionRowBuilder,
    ButtonBuilder,
    ButtonStyle,
    ModalBuilder,
    TextInputBuilder,
    TextInputStyle,
    PermissionFlagsBits
} = require('discord.js');
const guildManager = require('./guildManager');

// Roles y canal por defecto de Vallecas RP (servidor principal)
const DEFAULT_VALLECAS_ROLE_SIN_WL = '1538186855961329774';
const DEFAULT_VALLECAS_ROLE_WL = '1538186137355685970';
const DEFAULT_VALLECAS_STAFF_ROLE = '1538191116610838691';
const DEFAULT_VALLECAS_SOLICITUDES_CH = '1517530849661288455';

const OWNER_IDS = new Set(['418558256840179722', '1308814761269395527']);

// ==========================================
// ESQUEMA MONGODB DE SOLICITUDES DE WHITELIST
// ==========================================
const wlApplicationSchema = new mongoose.Schema({
    appId: { type: String, required: true, unique: true, index: true },
    guildId: { type: String, required: true, index: true },
    applicantId: { type: String, required: true, index: true },
    applicantTag: { type: String, default: '' },
    applicantAvatar: { type: String, default: '' },
    reviewChannelId: { type: String, default: '' },
    reviewMessageId: { type: String, default: '' },
    auditMessageId: { type: String, default: '' },
    status: { type: String, enum: ['pending', 'approved', 'denied'], default: 'pending', index: true },
    answers: {
        q1: { type: String, default: '' },
        q2: { type: String, default: '' },
        q3: { type: String, default: '' },
        q4: { type: String, default: '' },
        q5: { type: String, default: '' }
    },
    submittedAt: { type: Date, default: Date.now },
    decidedAt: { type: Date, default: null },
    decidedBy: { type: String, default: '' },
    decidedByTag: { type: String, default: '' },
    reason: { type: String, default: '' },
    privateNote: { type: String, default: '' }
}, { timestamps: true });

// Caché en memoria (respaldo instantáneo + lectura rápida para !panel-tickets)
const memoryApps = new Map(); // appId -> appObj
const decidingLocks = new Set(); // appId -> bloqueo anti doble clic simultáneo

function getWlModelForGuild(guildId) {
    if (mongoose.connection.readyState !== 1) return null;
    if (!guildId || guildManager.isPrimaryGuild(guildId)) {
        return mongoose.models.WlApplication || mongoose.model('WlApplication', wlApplicationSchema);
    }
    return guildManager.getGuildModel(guildId, 'WlApplication', wlApplicationSchema);
}

function getGuildWlSettings(guildId) {
    const isPrimary = !guildId || guildManager.isPrimaryGuild(guildId);
    const cfg = guildManager.getGuildConfig(guildId) || {};
    return {
        isPrimary,
        roleSinWlId: String(cfg.ROLE_SIN_WL_ID || (isPrimary ? DEFAULT_VALLECAS_ROLE_SIN_WL : '')).trim(),
        roleWlId: String(cfg.ROLE_WL_ID || (isPrimary ? DEFAULT_VALLECAS_ROLE_WL : '')).trim(),
        staffRoleId: String(cfg.ROLE_STAFF_ID || (isPrimary ? DEFAULT_VALLECAS_STAFF_ROLE : '')).trim(),
        directivaRoleId: String(cfg.ROLE_DIRECTIVA_ID || '').trim(),
        reviewChannelId: String(cfg.CHANNEL_WL_REVISION_ID || cfg.CHANNEL_SOLICITUDES_ID || (isPrimary ? DEFAULT_VALLECAS_SOLICITUDES_CH : '')).trim(),
        panelChannelId: String(cfg.CHANNEL_WL_PANEL_ID || '').trim(),
        panelMessageId: String(cfg.MSG_WL_PANEL_ID || '').trim()
    };
}

function isGuildStaff(member) {
    if (!member) return false;
    if (OWNER_IDS.has(String(member.id))) return true;
    const settings = getGuildWlSettings(member.guild?.id);
    if (settings.staffRoleId && member.roles?.cache?.has(settings.staffRoleId)) return true;
    if (settings.directivaRoleId && member.roles?.cache?.has(settings.directivaRoleId)) return true;
    if (member.permissions?.has(PermissionFlagsBits.Administrator) || member.permissions?.has(PermissionFlagsBits.ManageGuild)) return true;
    return false;
}

function trimField(val, max = 1000) {
    const s = String(val || '—').trim() || '—';
    return s.length > max ? `${s.slice(0, max - 3)}...` : s;
}

function generateAppId() {
    const ts = Date.now().toString(36);
    const rnd = Math.random().toString(36).slice(2, 6);
    return `wl_${ts}_${rnd}`;
}

async function saveWlApp(app) {
    memoryApps.set(app.appId, app);
    const Model = getWlModelForGuild(app.guildId);
    if (Model) {
        try {
            await Model.findOneAndUpdate(
                { appId: app.appId },
                { $set: app },
                { upsert: true }
            );
        } catch (e) {
            console.error('⚠️ [WHITELIST SYS] Error guardando solicitud en MongoDB:', e.message);
        }
    }
}

async function fetchWlApp(guildId, appId) {
    if (memoryApps.has(appId)) return memoryApps.get(appId);
    const Model = getWlModelForGuild(guildId);
    if (Model) {
        try {
            const doc = await Model.findOne({ appId }).lean();
            if (doc) {
                memoryApps.set(appId, doc);
                return doc;
            }
        } catch (_) { }
    }
    return null;
}

async function hasPendingWlApp(guildId, userId) {
    for (const app of memoryApps.values()) {
        if (app.guildId === guildId && app.applicantId === userId && app.status === 'pending') {
            return app;
        }
    }
    const Model = getWlModelForGuild(guildId);
    if (Model) {
        try {
            const doc = await Model.findOne({ guildId, applicantId: userId, status: 'pending' }).lean();
            if (doc) {
                memoryApps.set(doc.appId, doc);
                return doc;
            }
        } catch (_) { }
    }
    return null;
}

/**
 * Devuelve las estadísticas en vivo de Whitelist para un servidor (usado por !panel-tickets y !wl-config).
 * - pending: solicitudes WL abiertas/pendientes de revisión ahora mismo
 * - approved: solicitudes WL aprobadas totales
 * - denied: solicitudes WL denegadas totales
 * - total: total de formularios WL enviados (pending + approved + denied)
 */
async function getWhitelistStats(guildId) {
    const gId = String(guildId || '');
    const Model = getWlModelForGuild(gId);
    if (Model) {
        try {
            const [pending, approved, denied] = await Promise.all([
                Model.countDocuments({ guildId: gId, status: 'pending' }),
                Model.countDocuments({ guildId: gId, status: 'approved' }),
                Model.countDocuments({ guildId: gId, status: 'denied' })
            ]);
            return {
                pending,
                approved,
                denied,
                total: pending + approved + denied
            };
        } catch (_) { }
    }

    // Respaldo en memoria
    let pending = 0;
    let approved = 0;
    let denied = 0;
    for (const app of memoryApps.values()) {
        if (app.guildId !== gId) continue;
        if (app.status === 'pending') pending++;
        else if (app.status === 'approved') approved++;
        else if (app.status === 'denied') denied++;
    }
    return { pending, approved, denied, total: pending + approved + denied };
}

// ==========================================
// CONSTRUCTORES DE EMBEDS Y COMPONENTES
// ==========================================
function buildWlPanelPayload(guild) {
    const v = guildManager.resolveGuildVisuals(guild?.id, 'whitelist');
    const serverName = v.name || guild?.name || 'VALLECAS RP';
    const iconUrl = v.logoUrl || guild?.iconURL?.({ size: 256 }) || undefined;

    const embed = new EmbedBuilder()
        .setColor(v.color)
        .setAuthor({
            name: `SISTEMA DE WHITELIST | ${serverName}`,
            iconURL: iconUrl
        })
        .setTitle('📋 SOLICITUD OFICIAL DE WHITELIST')
        .setDescription(
            `\u200B\n` +
            `👋 ¡Bienvenido al acceso oficial de **${serverName}** 🇪🇸!\n\n` +
            `Pulsa el botón verde de abajo para abrir y rellenar tu **formulario oficial de Whitelist**.\n\n` +
            `📌 **| Información importante:**\n` +
            `> 🔞 **Edad mínima obligatoria:** **+18**.\n` +
            `> ⏱️ La revisión suele hacerse **en el mismo día**, aunque puede tardar un poco más según el volumen.\n` +
            `> ⚠️ Si la Whitelist está **incompleta**, poco elaborada o generada con **IA**, será **denegada automáticamente**.\n` +
            `> 📩 Recibirás el resultado automáticamente por **Mensaje Privado (DM)** y en el canal oficial.\n\n` +
            `✨ *Gracias por tu paciencia. ¡Que empiece tu historia en **${serverName}**!* ✨`
        )
        .setFooter({
            text: `${serverName} • Departamento de Whitelist`,
            iconURL: iconUrl
        })
        .setTimestamp();

    if (iconUrl) embed.setThumbnail(iconUrl);
    if (v.bannerUrl) embed.setImage(v.bannerUrl);

    const row = new ActionRowBuilder().addComponents(
        new ButtonBuilder()
            .setCustomId('wl_sys_open_modal')
            .setLabel('Solicitar Whitelist')
            .setStyle(ButtonStyle.Success)
            .setEmoji('📋')
    );

    return {
        embeds: [embed],
        components: [row],
        files: [...v.files]
    };
}

function buildWlFormModal() {
    const modal = new ModalBuilder()
        .setCustomId('wl_sys_submit_modal')
        .setTitle('📋 Formulario Oficial de Whitelist');

    modal.addComponents(
        new ActionRowBuilder().addComponents(
            new TextInputBuilder()
                .setCustomId('wl_q1')
                .setLabel('🎭 ¿QUÉ ES EL ROL?')
                .setPlaceholder('Explica con tus palabras qué significa para ti hacer roleplay. (Máx. 500 caracteres)')
                .setStyle(TextInputStyle.Paragraph)
                .setRequired(true)
                .setMaxLength(500)
        ),
        new ActionRowBuilder().addComponents(
            new TextInputBuilder()
                .setCustomId('wl_q2')
                .setLabel('❤️ VALORACIÓN DE VIDA')
                .setPlaceholder('Si tu personaje está rodeado por varios jugadores armados, ¿qué harías? (Máx. 500 car.)')
                .setStyle(TextInputStyle.Paragraph)
                .setRequired(true)
                .setMaxLength(500)
        ),
        new ActionRowBuilder().addComponents(
            new TextInputBuilder()
                .setCustomId('wl_q3')
                .setLabel('💀 VIDA ÚNICA - MUERTE PERMANENTE PKT')
                .setPlaceholder('Si caes sin EMS tu historia acaba. Valora tu vida. Respuesta: Sí, entiendo.')
                .setStyle(TextInputStyle.Short)
                .setRequired(true)
                .setMaxLength(200)
        ),
        new ActionRowBuilder().addComponents(
            new TextInputBuilder()
                .setCustomId('wl_q4')
                .setLabel('📖 HISTORIA DE TU PERSONAJE (OBLIGATORIO)')
                .setPlaceholder('Mín. 8-10 líneas. Incluye: Pasado, Personalidad y Motivo en la ciudad (sin clichés).')
                .setStyle(TextInputStyle.Paragraph)
                .setRequired(true)
                .setMaxLength(2000)
        ),
        new ActionRowBuilder().addComponents(
            new TextInputBuilder()
                .setCustomId('wl_q5')
                .setLabel('🪪 DATOS OOC DEL JUGADOR (OBLIGATORIO)')
                .setPlaceholder('» Nombre OOC: | » Edad OOC: | » Ciudad y país OOC:')
                .setStyle(TextInputStyle.Paragraph)
                .setRequired(true)
                .setMaxLength(300)
        )
    );

    return modal;
}

function buildWlDecisionModal(action, appId) {
    const isApprove = action === 'approve';
    const modal = new ModalBuilder()
        .setCustomId(`wl_sys_decide_${action}:${appId}`)
        .setTitle(isApprove ? '✅ Aprobar Solicitud de Whitelist' : '❌ Denegar Solicitud de Whitelist');

    modal.addComponents(
        new ActionRowBuilder().addComponents(
            new TextInputBuilder()
                .setCustomId('wl_reason')
                .setLabel('Razón (Opcional)')
                .setPlaceholder('Se compartirá con el solicitante por DM si proporcionas una.')
                .setStyle(TextInputStyle.Paragraph)
                .setRequired(false)
                .setMaxLength(500)
        ),
        new ActionRowBuilder().addComponents(
            new TextInputBuilder()
                .setCustomId('wl_private_note')
                .setLabel('Nota Privada del Equipo (Opcional)')
                .setPlaceholder('Solo para uso interno del Staff — nunca se muestra al solicitante.')
                .setStyle(TextInputStyle.Paragraph)
                .setRequired(false)
                .setMaxLength(500)
        )
    );

    return modal;
}

function formatQuoteAnswer(val, max = 1400) {
    const raw = trimField(val, max);
    return raw
        .split(/\r?\n/)
        .map(line => `> ${line.trim() || '\u200B'}`)
        .join('\n');
}

function buildReviewEmbed(guild, app) {
    const v = guildManager.resolveGuildVisuals(guild?.id);
    const settings = getGuildWlSettings(guild?.id);
    const serverName = v.name || guild?.name || 'VALLECAS RP';
    const guildIcon = guild?.iconURL?.({ size: 256 }) || v.logoUrl || undefined;
    const isPending = app.status === 'pending';
    const isApproved = app.status === 'approved';

    const color = isPending ? 0xF1C40F : (isApproved ? 0x2ECC71 : 0xE74C3C);
    const title = isPending
        ? '📋 Nueva Solicitud de Whitelist'
        : (isApproved ? '📋 Whitelist • Solicitud Aprobada' : '📋 Whitelist • Solicitud Denegada');

    const submittedTs = Math.floor(new Date(app.submittedAt || Date.now()).getTime() / 1000);
    const decidedTs = app.decidedAt ? Math.floor(new Date(app.decidedAt).getTime() / 1000) : null;

    let qaDesc =
        `<@${app.applicantId}> ha enviado una solicitud para **📋 Whitelist**.\n\n` +
        `────────────────────────────\n\n` +
        `🎭 **| ¿Qué es el Rol?**\n` +
        `${formatQuoteAnswer(app.answers?.q1, 500)}\n\n` +
        `❤️ **| Valoración de Vida**\n` +
        `${formatQuoteAnswer(app.answers?.q2, 500)}\n\n` +
        `💀 **| Vida Única — Muerte Permanente (PKT)**\n` +
        `${formatQuoteAnswer(app.answers?.q3, 250)}\n\n` +
        `📖 **| Historia del Personaje**\n` +
        `${formatQuoteAnswer(app.answers?.q4, 1800)}\n\n` +
        `🪪 **| Datos OOC del Jugador**\n` +
        `${formatQuoteAnswer(app.answers?.q5, 350)}\n\n` +
        `────────────────────────────`;

    if (qaDesc.length > 4050) {
        qaDesc = `${qaDesc.slice(0, 4020)}...\n\n────────────────────────────`;
    }

    const embed = new EmbedBuilder()
        .setColor(color)
        .setAuthor({
            name: `${app.applicantTag || 'Postulante'} • ${serverName}`,
            iconURL: app.applicantAvatar || guildIcon
        })
        .setTitle(title)
        .setDescription(qaDesc);

    if (guildIcon && !guildIcon.startsWith('attachment://')) {
        embed.setThumbnail(guildIcon);
    }

    if (isPending) {
        embed.addFields(
            { name: 'Solicitante', value: `<@${app.applicantId}>`, inline: true },
            { name: 'Estado', value: '⏳ Pendiente de revisión', inline: true },
            { name: 'Enviada El', value: `<t:${submittedTs}:f>`, inline: true }
        );
        embed.setFooter({ text: `${serverName} • Revisión Oficial de Whitelist` });
        embed.setTimestamp(new Date(app.submittedAt || Date.now()));
    } else {
        embed.addFields(
            { name: 'Solicitante', value: `<@${app.applicantId}>`, inline: true },
            { name: 'Decidido Por', value: app.decidedBy ? `<@${app.decidedBy}>` : 'Equipo de Staff', inline: true },
            { name: 'Decisión', value: isApproved ? '✅ Aprobada' : '❌ Denegada', inline: true },
            { name: 'Enviada El', value: `<t:${submittedTs}:f>`, inline: true },
            { name: 'Decidida El', value: decidedTs ? `<t:${decidedTs}:f>` : `<t:${Math.floor(Date.now() / 1000)}:f>`, inline: true }
        );

        if (isApproved) {
            if (settings.roleWlId) {
                embed.addFields({ name: 'Roles Concedidos', value: `<@&${settings.roleWlId}>`, inline: false });
            }
            if (settings.roleSinWlId) {
                embed.addFields({ name: 'Roles Eliminados', value: `<@&${settings.roleSinWlId}>`, inline: false });
            }
        }

        if (app.reason && app.reason.trim()) {
            embed.addFields({ name: 'Razón', value: trimField(app.reason, 900), inline: false });
        }
        if (app.privateNote && app.privateNote.trim()) {
            embed.addFields({ name: 'Nota Privada del Equipo', value: trimField(app.privateNote, 900), inline: false });
        }

        embed.setFooter({ text: `${serverName} • Solicitud ${isApproved ? 'Aprobada' : 'Denegada'}` });
        embed.setTimestamp(new Date(app.decidedAt || Date.now()));
    }

    return embed;
}

function buildReviewButtonsRow(appId) {
    return new ActionRowBuilder().addComponents(
        new ButtonBuilder()
            .setCustomId(`wl_sys_approve:${appId}`)
            .setLabel('Aprobar')
            .setStyle(ButtonStyle.Success)
            .setEmoji('✅'),
        new ButtonBuilder()
            .setCustomId(`wl_sys_deny:${appId}`)
            .setLabel('Denegar')
            .setStyle(ButtonStyle.Danger)
            .setEmoji('❌')
    );
}

function buildDecisionDmPayload(guild, app, isApproved) {
    const bannerType = isApproved ? 'aprobado' : 'denegado';
    const v = guildManager.resolveGuildVisuals(guild?.id, bannerType);
    const cfg = v.config || {};
    const serverName = v.name || guild?.name || 'VALLECAS RP';
    const iconUrl = v.logoUrl || guild?.iconURL?.({ size: 256 }) || undefined;
    const submittedTs = Math.floor(new Date(app.submittedAt || Date.now()).getTime() / 1000);
    const decidedTs = Math.floor(new Date(app.decidedAt || Date.now()).getTime() / 1000);

    const canalNormativas = cfg.CHANNEL_NORMATIVAS_ID ? `<#${cfg.CHANNEL_NORMATIVAS_ID}>` : (v.isPrimary ? '<#1517530848658849996>' : '`#normativas`');
    const canalTickets = cfg.CHANNEL_TICKETS_ID ? `<#${cfg.CHANNEL_TICKETS_ID}>` : (v.isPrimary ? '<#1517530849334136844>' : '`#tickets`');
    const canalGeneral = cfg.CHANNEL_GENERAL_ID ? `<#${cfg.CHANNEL_GENERAL_ID}>` : (v.isPrimary ? '<#1517530849032016002>' : '`#general`');
    const cleanReason = (app.reason || '').trim();
    const staffDisplay = app.decidedBy ? `<@${app.decidedBy}>` : 'Equipo de Staff';

    let description;
    if (isApproved) {
        const reasonBlock = cleanReason
            ? `💬 **| Mensaje del Equipo de Staff:**\n${formatQuoteAnswer(cleanReason, 900)}\n\n`
            : '';

        description =
            `\u200B\n` +
            `✨ ¡Enhorabuena **<@${app.applicantId}>**! Tu solicitud de Whitelist en **${serverName}** 🇪🇸 ha sido **aprobada con éxito** por el equipo de Staff.\n\n` +
            `────────────────────────────\n\n` +
            reasonBlock +
            `📌 **| Detalles de tu Solicitud:**\n` +
            `> 🏙️ **Servidor:** **${serverName}**\n` +
            `> 📅 **Enviada:** <t:${submittedTs}:f>\n` +
            `> ✅ **Aprobada:** <t:${decidedTs}:f>\n` +
            `> 🛡️ **Aprobado por:** ${staffDisplay}\n\n` +
            `🚀 **| Primeros pasos en la ciudad:**\n` +
            `> 🎭 Ya tienes asignado tu rol oficial de **Whitelist**.\n` +
            `> 📝 **Normativas:** ${canalNormativas} ❗\n` +
            `> 📁 **¿Dudas o soporte?:** ${canalTickets} ❗\n` +
            `> 🌍 **Comunidad:** ${canalGeneral} ❗\n\n` +
            `🇪🇸 **| ¡Bienvenido a ${serverName}! |** 🇪🇸`;
    } else {
        const reasonText = cleanReason
            ? formatQuoteAnswer(cleanReason, 900)
            : '> *No se especificó un motivo concreto. Revisa las normativas y desarrolla con más detalle tu historia de personaje y los conceptos de rol.*';

        description =
            `\u200B\n` +
            `⚠️ Hola **<@${app.applicantId}>**, lamentamos informarte de que en esta ocasión tu solicitud de Whitelist en **${serverName}** 🇪🇸 **ha sido denegada**.\n\n` +
            `────────────────────────────\n\n` +
            `📋 **| Motivo de la Denegación:**\n` +
            `${reasonText}\n\n` +
            `📌 **| Detalles de tu Solicitud:**\n` +
            `> 🏙️ **Servidor:** **${serverName}**\n` +
            `> 📅 **Enviada:** <t:${submittedTs}:f>\n` +
            `> ❌ **Revisada:** <t:${decidedTs}:f>\n` +
            `> 🛡️ **Revisado por:** ${staffDisplay}\n\n` +
            `💡 **| ¿Cómo mejorar para tu próxima postulación?**\n` +
            `> • Corrige el **motivo indicado arriba** antes de enviar tu nuevo formulario.\n` +
            `> • Repasa la normativa oficial en ${canalNormativas} ❗\n` +
            `> • Si tienes alguna duda, abre ticket en ${canalTickets} ❗\n` +
            `> • Conservas tu acceso para **volver a postularte** cuando estés listo.\n\n` +
            `🇪🇸 **| ¡Te esperamos pronto en ${serverName}! |** 🇪🇸`;
    }

    const embed = new EmbedBuilder()
        .setColor(isApproved ? 0x2ECC71 : 0xE74C3C)
        .setAuthor({
            name: `SISTEMA DE WHITELIST | ${serverName}`,
            iconURL: iconUrl
        })
        .setTitle(isApproved ? '🎉 ¡WHITELIST APROBADA!' : '❌ ¡WHITELIST DENEGADA!')
        .setDescription(description)
        .setFooter({
            text: isApproved ? `${serverName} • ¡Bienvenido a la ciudad!` : `${serverName} • Sistema Oficial de Whitelist`,
            iconURL: iconUrl
        })
        .setTimestamp(new Date(app.decidedAt || Date.now()));

    if (iconUrl) embed.setThumbnail(iconUrl);
    if (v.bannerUrl) embed.setImage(v.bannerUrl);

    const components = [];
    if (guild?.id) {
        components.push(
            new ActionRowBuilder().addComponents(
                new ButtonBuilder()
                    .setLabel('Visitar Servidor')
                    .setStyle(ButtonStyle.Link)
                    .setEmoji('🌐')
                    .setURL(`https://discord.com/channels/${guild.id}`)
            )
        );
    }

    return {
        embeds: [embed],
        files: [...v.files],
        components
    };
}

function buildEphemeralNotice(guild, { title, description, color }) {
    const v = guildManager.resolveGuildVisuals(guild?.id);
    const serverName = v.name || guild?.name || 'VALLECAS RP';
    const guildIcon = guild?.iconURL?.({ size: 256 }) || undefined;
    return new EmbedBuilder()
        .setColor(color || v.color)
        .setAuthor({ name: `SISTEMA DE WHITELIST | ${serverName}`, iconURL: guildIcon })
        .setTitle(title)
        .setDescription(description)
        .setFooter({ text: `${serverName} • Sistema de Whitelist`, iconURL: guildIcon })
        .setTimestamp();
}

// ==========================================
// INICIALIZACIÓN DEL MÓDULO
// ==========================================
function initWhitelistSystem(client, hooks = {}) {
    console.log('📋 [WHITELIST SYS] Módulo independiente de formularios WL cargado (!panel-wl, !setwl-canal, !setwl-roles, !wl-config).');

    // Precargar solicitudes pendientes en caché al arrancar
    const warmWlCache = async (attempt = 0) => {
        try {
            if (mongoose.connection.readyState !== 1 && attempt < 5) {
                setTimeout(() => warmWlCache(attempt + 1), 4000);
                return;
            }
            for (const guild of client.guilds.cache.values()) {
                const Model = getWlModelForGuild(guild.id);
                if (Model) {
                    const pendingDocs = await Model.find({ guildId: guild.id, status: 'pending' }).lean().catch(() => []);
                    for (const doc of pendingDocs) {
                        memoryApps.set(doc.appId, doc);
                    }
                }

                // Auto-sincronizar el texto del panel !panel-wl ya publicado al reiniciar
                try {
                    const s = getGuildWlSettings(guild.id);
                    if (s.panelChannelId && s.panelMessageId) {
                        const panCh = guild.channels.cache.get(s.panelChannelId) || await guild.channels.fetch(s.panelChannelId).catch(() => null);
                        if (panCh && panCh.isTextBased()) {
                            const panMsg = await panCh.messages.fetch(s.panelMessageId).catch(() => null);
                            if (panMsg && panMsg.editable) {
                                const curDesc = panMsg.embeds?.[0]?.description || '';
                                const fresh = buildWlPanelPayload(guild);
                                const freshDesc = fresh.embeds?.[0]?.description || '';
                                if (curDesc !== freshDesc) {
                                    await panMsg.edit(fresh).catch(() => {});
                                }
                            }
                        }
                    }
                } catch (_) { }
            }
        } catch (_) { }
    };

    if (client.isReady()) {
        setTimeout(() => warmWlCache(0), 2500);
    } else {
        client.once('ready', () => setTimeout(() => warmWlCache(0), 3000));
    }

    // ------------------------------------------
    // 1. COMANDOS DE CONFIGURACIÓN Y PANEL
    // ------------------------------------------
    client.on('messageCreate', async (message) => {
        try {
            if (message.author.bot || !message.guild) return;
            const content = (message.content || '').trim();
            if (!content.startsWith('!')) return;

            const args = content.split(/\s+/);
            const cmd = args[0].toLowerCase();

            // A) Publicar panel oficial de Whitelist (!panel-wl / !panel-whitelist / !fijar-wl)
            if (['!panel-wl', '!panelwl', '!panel-whitelist', '!panelwhitelist', '!fijar-wl', '!crear-panel-wl'].includes(cmd)) {
                if (!isGuildStaff(message.member)) return;
                await message.delete().catch(() => {});

                const payload = buildWlPanelPayload(message.guild);
                const sent = await message.channel.send(payload).catch(err => {
                    console.error('❌ [WHITELIST SYS] Error enviando panel WL:', err.message);
                    return null;
                });

                if (sent) {
                    await guildManager.setGuildConfigKey(message.guild.id, 'CHANNEL_WL_PANEL_ID', message.channel.id).catch(() => {});
                    await guildManager.setGuildConfigKey(message.guild.id, 'MSG_WL_PANEL_ID', sent.id).catch(() => {});
                }
                return;
            }

            // B) Configurar canal de revisión de solicitudes WL (!setwl-canal <#canal|ID>)
            if (['!setwl-canal', '!setcanal-wl', '!setwl-revision'].includes(cmd)) {
                if (!isGuildStaff(message.member)) return;
                await message.delete().catch(() => {});

                const rawCh = args[1]?.replace(/[<#>]/g, '').trim();
                const targetCh = message.mentions.channels.first()
                    || (rawCh ? message.guild.channels.cache.get(rawCh) : null)
                    || message.channel;

                await guildManager.setGuildConfigKey(message.guild.id, 'CHANNEL_WL_REVISION_ID', targetCh.id);
                const m = await message.channel.send({
                    embeds: [buildEphemeralNotice(message.guild, {
                        title: '📥 Canal de Revisión WL Configurado',
                        description: `Todas las solicitudes enviadas desde \`!panel-wl\` llegarán a <#${targetCh.id}> (\`${targetCh.id}\`) con botones de Aprobar/Denegar y auditoría Anti-IA.`,
                        color: 0x2ECC71
                    })]
                }).catch(() => null);
                if (m) setTimeout(() => m.delete().catch(() => {}), 8000);
                return;
            }

            // C) Configurar roles SIN WL y WL (!setwl-roles <@SinWL|ID> <@WL|ID>)
            if (['!setwl-roles', '!setroles-wl', '!setwl-rol'].includes(cmd)) {
                if (!isGuildStaff(message.member)) return;
                await message.delete().catch(() => {});

                const rawSin = args[1]?.replace(/[<@&>]/g, '').trim();
                const rawWl = args[2]?.replace(/[<@&>]/g, '').trim();
                if (!rawSin || !rawWl || !/^\d{17,20}$/.test(rawSin) || !/^\d{17,20}$/.test(rawWl)) {
                    const m = await message.channel.send('⚠️ **Uso:** `!setwl-roles <@RolSinWL o ID> <@RolWL o ID>`').catch(() => null);
                    if (m) setTimeout(() => m.delete().catch(() => {}), 8000);
                    return;
                }

                await guildManager.setGuildConfigKey(message.guild.id, 'ROLE_SIN_WL_ID', rawSin);
                await guildManager.setGuildConfigKey(message.guild.id, 'ROLE_WL_ID', rawWl);
                const m = await message.channel.send({
                    embeds: [buildEphemeralNotice(message.guild, {
                        title: '🎭 Roles de Whitelist Configurados',
                        description: `> 🚫 **Rol requerido (Sin WL):** <@&${rawSin}>\n> ✅ **Rol otorgado al aprobar (WL):** <@&${rawWl}>`,
                        color: 0x2ECC71
                    })]
                }).catch(() => null);
                if (m) setTimeout(() => m.delete().catch(() => {}), 8000);
                return;
            }

            // D) Ver configuración y contadores en vivo (!wl-config / !config-wl / !verwl)
            if (['!wl-config', '!config-wl', '!verwl', '!wl-estado'].includes(cmd)) {
                if (!isGuildStaff(message.member)) return;
                await message.delete().catch(() => {});

                const s = getGuildWlSettings(message.guild.id);
                const stats = await getWhitelistStats(message.guild.id);
                const embed = buildEphemeralNotice(message.guild, {
                    title: '⚙️ Configuración y Estadísticas de Whitelist',
                    description:
                        `📌 **CONFIGURACIÓN ACTUAL:**\n` +
                        `> 📥 **Canal de Revisión:** ${s.reviewChannelId ? `<#${s.reviewChannelId}>` : '❌ Sin configurar'}\n` +
                        `> 🚫 **Rol SIN WL (requerido):** ${s.roleSinWlId ? `<@&${s.roleSinWlId}>` : '❌ Sin configurar'}\n` +
                        `> ✅ **Rol WL (al aprobar):** ${s.roleWlId ? `<@&${s.roleWlId}>` : '❌ Sin configurar'}\n\n` +
                        `📊 **CONTADORES EN VIVO (CONECTADOS A \`!panel-tickets\`):**\n` +
                        `> 📝 **WL Abiertas (Pendientes):** \`${stats.pending}\`\n` +
                        `> ✅ **WL Aprobadas:** \`${stats.approved}\`\n` +
                        `> ❌ **WL Denegadas:** \`${stats.denied}\`\n` +
                        `> 🗂️ **Total Formularios Enviados:** \`${stats.total}\``
                });
                const m = await message.channel.send({ embeds: [embed] }).catch(() => null);
                if (m) setTimeout(() => m.delete().catch(() => {}), 15000);
                return;
            }
        } catch (err) {
            console.error('⚠️ [WHITELIST SYS messageCreate Error]:', err.message);
        }
    });

    // ------------------------------------------
    // 2. INTERACCIONES: BOTÓN ABRIR, MODAL ENVÍO, BOTONES APROBAR/DENEGAR Y MODAL DECISIÓN
    // ------------------------------------------
    client.on('interactionCreate', async (interaction) => {
        try {
            if (!interaction.guild) return;

            // A) Botón "📋 Solicitar Whitelist" -> Validar rol SIN WL y abrir Modal
            if (interaction.isButton() && interaction.customId === 'wl_sys_open_modal') {
                const settings = getGuildWlSettings(interaction.guild.id);
                const member = interaction.member;

                // Verificar si ya tiene el rol WL (y no tiene Sin WL)
                if (settings.roleWlId && member.roles?.cache?.has(settings.roleWlId) && (!settings.roleSinWlId || !member.roles?.cache?.has(settings.roleSinWlId))) {
                    return interaction.reply({
                        embeds: [buildEphemeralNotice(interaction.guild, {
                            title: '✅ Ya tienes Whitelist',
                            description: `Ya cuentas con el rol <@&${settings.roleWlId}>. No necesitas volver a enviar el formulario.`,
                            color: 0x2ECC71
                        })],
                        ephemeral: true
                    });
                }

                // Restricción estricta: SOLO personas con el rol SIN WL
                if (settings.roleSinWlId && !member.roles?.cache?.has(settings.roleSinWlId)) {
                    return interaction.reply({
                        embeds: [buildEphemeralNotice(interaction.guild, {
                            title: '⛔ Acceso Restringido',
                            description: `Este formulario de Whitelist solo está habilitado para usuarios con el rol <@&${settings.roleSinWlId}>.`,
                            color: 0xE74C3C
                        })],
                        ephemeral: true
                    });
                }

                // Comprobar si ya tiene una solicitud pendiente en revisión
                const existingPending = await hasPendingWlApp(interaction.guild.id, interaction.user.id);
                if (existingPending) {
                    return interaction.reply({
                        embeds: [buildEphemeralNotice(interaction.guild, {
                            title: '⏳ Ya tienes una solicitud en revisión',
                            description: 'Ya enviaste una solicitud de Whitelist que está pendiente de revisión por el Staff. Recibirás un mensaje privado (DM) en cuanto se resuelva.',
                            color: 0xF1C40F
                        })],
                        ephemeral: true
                    });
                }

                // Abrir el formulario modal directamente
                await interaction.showModal(buildWlFormModal());
                return;
            }

            // B) Envío del Formulario Modal de Whitelist
            if (interaction.isModalSubmit() && interaction.customId === 'wl_sys_submit_modal') {
                await interaction.deferReply({ ephemeral: true }).catch(() => {});

                const guild = interaction.guild;
                const settings = getGuildWlSettings(guild.id);
                const member = interaction.member;

                // Doble validación de seguridad por rol SIN WL
                if (settings.roleSinWlId && !member.roles?.cache?.has(settings.roleSinWlId)) {
                    return interaction.editReply({
                        embeds: [buildEphemeralNotice(guild, {
                            title: '⛔ Acceso Restringido',
                            description: `Solo los usuarios con el rol <@&${settings.roleSinWlId}> pueden enviar la solicitud de Whitelist.`,
                            color: 0xE74C3C
                        })]
                    });
                }

                const existingPending = await hasPendingWlApp(guild.id, interaction.user.id);
                if (existingPending) {
                    return interaction.editReply({
                        embeds: [buildEphemeralNotice(guild, {
                            title: '⏳ Solicitud ya en revisión',
                            description: 'Ya tienes una solicitud pendiente. Espera a que el Staff la revise.',
                            color: 0xF1C40F
                        })]
                    });
                }

                const reviewChannel = settings.reviewChannelId
                    ? (guild.channels.cache.get(settings.reviewChannelId) || await guild.channels.fetch(settings.reviewChannelId).catch(() => null))
                    : null;

                if (!reviewChannel || !reviewChannel.isTextBased()) {
                    return interaction.editReply({
                        embeds: [buildEphemeralNotice(guild, {
                            title: '⚠️ Canal de Revisión No Configurado',
                            description: 'El equipo de administración todavía no ha configurado el canal de revisión de Whitelist (`!setwl-canal`).',
                            color: 0xE74C3C
                        })]
                    });
                }

                const q1 = interaction.fields.getTextInputValue('wl_q1').trim();
                const q2 = interaction.fields.getTextInputValue('wl_q2').trim();
                const q3 = interaction.fields.getTextInputValue('wl_q3').trim();
                const q4 = interaction.fields.getTextInputValue('wl_q4').trim();
                const q5 = interaction.fields.getTextInputValue('wl_q5').trim();

                const appId = generateAppId();
                const app = {
                    appId,
                    guildId: guild.id,
                    applicantId: interaction.user.id,
                    applicantTag: interaction.user.username || interaction.user.tag || 'Usuario',
                    applicantAvatar: interaction.user.displayAvatarURL({ size: 256 }),
                    reviewChannelId: reviewChannel.id,
                    reviewMessageId: '',
                    auditMessageId: '',
                    status: 'pending',
                    answers: { q1, q2, q3, q4, q5 },
                    submittedAt: new Date(),
                    decidedAt: null,
                    decidedBy: '',
                    decidedByTag: '',
                    reason: '',
                    privateNote: ''
                };

                const reviewEmbed = buildReviewEmbed(guild, app);
                const sentReview = await reviewChannel.send({
                    embeds: [reviewEmbed],
                    components: [buildReviewButtonsRow(appId)]
                }).catch(err => {
                    console.error('❌ [WHITELIST SYS] Error publicando solicitud:', err.message);
                    return null;
                });

                if (!sentReview) {
                    return interaction.editReply({
                        embeds: [buildEphemeralNotice(guild, {
                            title: '❌ Error al Enviar',
                            description: 'No se pudo enviar tu solicitud al canal de revisión. Avisa a un miembro del Staff.',
                            color: 0xE74C3C
                        })]
                    });
                }

                app.reviewMessageId = sentReview.id;
                await saveWlApp(app);

                // Refrescar !panel-tickets al instante (0ms) -> suma +1 en WL abiertas y total
                if (typeof client.notifyTicketMonitor === 'function') {
                    client.notifyTicketMonitor(guild.id);
                }

                // Confirmación efímera al solicitante
                await interaction.editReply({
                    embeds: [buildEphemeralNotice(guild, {
                        title: '✅ Solicitud de Whitelist Enviada',
                        description: 'Tu solicitud se ha enviado correctamente. Nuestro equipo de Staff la revisará lo antes posible y recibirás la respuesta por **Mensaje Privado (DM)**. ¡Gracias por tu interés!',
                        color: 0x2ECC71
                    })]
                });

                // Ejecutar auditoría Anti-IA automática en segundo plano (justo debajo de la solicitud)
                if (typeof hooks.runAntiIaAudit === 'function') {
                    const textToAudit = [q4, q1, q2].filter(t => t && t.length > 5).join('\n\n');
                    hooks.runAntiIaAudit({
                        channel: reviewChannel,
                        reviewMessageId: sentReview.id,
                        applicantMention: `<@${interaction.user.id}>`,
                        textToAudit,
                        guild
                    }).then(async (auditMsgId) => {
                        if (auditMsgId) {
                            app.auditMessageId = auditMsgId;
                            await saveWlApp(app);
                        }
                    }).catch(() => {});
                }
                return;
            }

            // C) Botones "✅ Aprobar" o "❌ Denegar" -> Validar Staff y abrir Modal de Decisión
            if (interaction.isButton() && (interaction.customId.startsWith('wl_sys_approve:') || interaction.customId.startsWith('wl_sys_deny:'))) {
                if (!isGuildStaff(interaction.member)) {
                    return interaction.reply({
                        embeds: [buildEphemeralNotice(interaction.guild, {
                            title: '⛔ Sin Permisos',
                            description: 'Solo el equipo de Staff puede aprobar o denegar solicitudes de Whitelist.',
                            color: 0xE74C3C
                        })],
                        ephemeral: true
                    });
                }

                const isApprove = interaction.customId.startsWith('wl_sys_approve:');
                const appId = interaction.customId.split(':')[1];
                const app = await fetchWlApp(interaction.guild.id, appId);

                if (!app) {
                    return interaction.reply({
                        embeds: [buildEphemeralNotice(interaction.guild, {
                            title: '⚠️ Solicitud no encontrada',
                            description: 'No se encontró esta solicitud en la base de datos.',
                            color: 0xF1C40F
                        })],
                        ephemeral: true
                    });
                }

                if (app.status !== 'pending') {
                    return interaction.reply({
                        embeds: [buildEphemeralNotice(interaction.guild, {
                            title: 'ℹ️ Ya Resuelta',
                            description: `Esta solicitud ya fue resuelta como **${app.status === 'approved' ? 'Aprobada' : 'Denegada'}** por ${app.decidedBy ? `<@${app.decidedBy}>` : 'Staff'}.`,
                            color: 0x95A5A6
                        })],
                        ephemeral: true
                    });
                }

                await interaction.showModal(buildWlDecisionModal(isApprove ? 'approve' : 'deny', appId));
                return;
            }

            // D) Envío del Modal de Decisión (Aprobar / Denegar)
            if (interaction.isModalSubmit() && (interaction.customId.startsWith('wl_sys_decide_approve:') || interaction.customId.startsWith('wl_sys_decide_deny:'))) {
                await interaction.deferReply({ ephemeral: true }).catch(() => {});

                if (!isGuildStaff(interaction.member)) {
                    return interaction.editReply({
                        embeds: [buildEphemeralNotice(interaction.guild, {
                            title: '⛔ Sin Permisos',
                            description: 'Solo el equipo de Staff puede resolver solicitudes de Whitelist.',
                            color: 0xE74C3C
                        })]
                    });
                }

                const isApproved = interaction.customId.startsWith('wl_sys_decide_approve:');
                const appId = interaction.customId.split(':')[1];

                if (decidingLocks.has(appId)) {
                    return interaction.editReply({
                        embeds: [buildEphemeralNotice(interaction.guild, {
                            title: '⏳ Procesando',
                            description: 'Otro miembro del Staff está resolviendo esta misma solicitud ahora mismo.',
                            color: 0xF1C40F
                        })]
                    });
                }

                decidingLocks.add(appId);
                try {
                    const guild = interaction.guild;
                    const settings = getGuildWlSettings(guild.id);
                    const app = await fetchWlApp(guild.id, appId);

                    if (!app) {
                        return interaction.editReply({
                            embeds: [buildEphemeralNotice(guild, {
                                title: '⚠️ Solicitud no encontrada',
                                description: 'No se encontró esta solicitud en la base de datos.',
                                color: 0xF1C40F
                            })]
                        });
                    }

                    if (app.status !== 'pending') {
                        return interaction.editReply({
                            embeds: [buildEphemeralNotice(guild, {
                                title: 'ℹ️ Ya Resuelta',
                                description: `Esta solicitud ya fue resuelta como **${app.status === 'approved' ? 'Aprobada' : 'Denegada'}**.`,
                                color: 0x95A5A6
                            })]
                        });
                    }

                    const reason = (interaction.fields.getTextInputValue('wl_reason') || '').trim();
                    const privateNote = (interaction.fields.getTextInputValue('wl_private_note') || '').trim();

                    // 1. Si se APRUEBA: quitar rol SIN WL y añadir rol WL
                    let roleStatusNote = '';
                    if (isApproved) {
                        const targetMember = await guild.members.fetch(app.applicantId).catch(() => null);
                        if (targetMember) {
                            const roleErrors = [];
                            if (settings.roleSinWlId && targetMember.roles.cache.has(settings.roleSinWlId)) {
                                await targetMember.roles.remove(settings.roleSinWlId, `WL aprobada por ${interaction.user.tag}`).catch(e => {
                                    roleErrors.push(`No se pudo quitar SIN WL: ${e.message}`);
                                });
                            }
                            if (settings.roleWlId && !targetMember.roles.cache.has(settings.roleWlId)) {
                                await targetMember.roles.add(settings.roleWlId, `WL aprobada por ${interaction.user.tag}`).catch(e => {
                                    roleErrors.push(`No se pudo añadir WL: ${e.message}`);
                                });
                            }
                            if (roleErrors.length > 0) {
                                roleStatusNote = `\n⚠️ *Aviso de roles:* ${roleErrors.join(' | ')}`;
                            } else {
                                roleStatusNote = `\n🎭 *Roles actualizados:* +<@&${settings.roleWlId}> / -<@&${settings.roleSinWlId}>`;
                            }
                        } else {
                            roleStatusNote = '\n⚠️ *El usuario ya no está en el servidor (no se pudieron actualizar sus roles).*';
                        }
                    }

                    // 2. Actualizar registro en MongoDB y memoria
                    app.status = isApproved ? 'approved' : 'denied';
                    app.decidedAt = new Date();
                    app.decidedBy = interaction.user.id;
                    app.decidedByTag = interaction.user.username || interaction.user.tag || 'Staff';
                    app.reason = reason;
                    app.privateNote = privateNote;
                    await saveWlApp(app);

                    // 3. Editar el mensaje original de la solicitud (cambia color a verde/rojo y quita botones)
                    try {
                        const revCh = guild.channels.cache.get(app.reviewChannelId) || await guild.channels.fetch(app.reviewChannelId).catch(() => null);
                        if (revCh && app.reviewMessageId) {
                            const revMsg = await revCh.messages.fetch(app.reviewMessageId).catch(() => null);
                            if (revMsg && revMsg.editable) {
                                await revMsg.edit({
                                    embeds: [buildReviewEmbed(guild, app)],
                                    components: []
                                }).catch(() => {});
                            }
                        }
                        // Borrar la tarjeta de auditoría Anti-IA asociada para mantener el canal limpio
                        if (revCh && app.auditMessageId) {
                            const auditMsg = await revCh.messages.fetch(app.auditMessageId).catch(() => null);
                            if (auditMsg) await auditMsg.delete().catch(() => {});
                        }
                    } catch (_) { }

                    // 4. Enviar notificación por DM al solicitante (con banner aprobado.png / denegado.png + logo, SIN nota privada)
                    let dmDelivered = false;
                    try {
                        const targetUser = await client.users.fetch(app.applicantId).catch(() => null);
                        if (targetUser) {
                            const dmPayload = buildDecisionDmPayload(guild, app, isApproved);
                            await targetUser.send(dmPayload);
                            dmDelivered = true;
                        }
                    } catch (_) {
                        dmDelivered = false;
                    }

                    // 5. Publicar anuncio público oficial en #aprobados / #denegados (si el hook está conectado)
                    try {
                        const staffMention = `<@${interaction.user.id}>`;
                        const userMention = `<@${app.applicantId}>`;
                        if (isApproved && typeof hooks.sendApprovedNotification === 'function' && guildManager.isPrimaryGuild(guild.id)) {
                            await hooks.sendApprovedNotification({ userMention, staffName: staffMention, reason }).catch(() => {});
                        } else if (!isApproved && typeof hooks.sendDeniedNotification === 'function' && guildManager.isPrimaryGuild(guild.id)) {
                            await hooks.sendDeniedNotification({ userMention, staffName: staffMention, reason }).catch(() => {});
                        }
                    } catch (_) { }

                    // 6. Refrescar !panel-tickets al instante (0ms) -> actualiza WL abiertas / aprobadas / denegadas
                    if (typeof client.notifyTicketMonitor === 'function') {
                        client.notifyTicketMonitor(guild.id);
                    }

                    // 7. Confirmación efímera al Staff
                    await interaction.editReply({
                        embeds: [buildEphemeralNotice(guild, {
                            title: isApproved ? '✅ Solicitud de Whitelist Aprobada' : '❌ Solicitud de Whitelist Denegada',
                            description:
                                `La solicitud de **📋 Whitelist** de <@${app.applicantId}> ha sido **${isApproved ? 'Aprobada' : 'Denegada'}**.` +
                                roleStatusNote +
                                `\n📩 **Notificación por DM:** ${dmDelivered ? '✅ Enviada correctamente' : '⚠️ El usuario tiene los DMs cerrados'}`,
                            color: isApproved ? 0x2ECC71 : 0xE74C3C
                        })]
                    });
                } finally {
                    decidingLocks.delete(appId);
                }
                return;
            }
        } catch (err) {
            console.error('⚠️ [WHITELIST SYS interactionCreate Error]:', err.message);
        }
    });
}

module.exports = {
    initWhitelistSystem,
    getWhitelistStats,
    getGuildWlSettings,
    wlApplicationSchema
};
