// ==========================================
// MÓDULO INDEPENDIENTE: DASHBOARDS EN VIVO DE SERVICIOS (VALLECAS RP)
// ==========================================
// Comandos disponibles (solo Staff):
//   - !panel-servicios  -> Estado general de todos los sistemas del bot (auto-actualiza cada 60s)
//   - !panel-locucion   -> Estado del sistema de locución, salas de soporte y motor de voz neuronal (auto-actualiza cada 30s)
//   - !panel-tickets    -> Monitor en tiempo real del asistente y categorías de tickets (auto-actualiza cada 60s)

const fs = require('fs');
const path = require('path');
const mongoose = require('mongoose');
const {
    EmbedBuilder,
    AttachmentBuilder,
    ActionRowBuilder,
    ButtonBuilder,
    ButtonStyle,
    PermissionFlagsBits
} = require('discord.js');

const botSettingSchema = new mongoose.Schema({
    key: { type: String, required: true, unique: true },
    value: mongoose.Schema.Types.Mixed
}, { timestamps: true });

const BotSetting = mongoose.models.BotSetting || mongoose.model('BotSetting', botSettingSchema);
const guildManager = require('./guildManager');
const ticketSystem = require('./ticketSystem');
const whitelistSystem = require('./whitelistSystem');

const ROLE_STAFF_ID = '1538191116610838691';

// Canales de voz del sistema de locución
const CANAL_ESPERA_ID = '1517530849334136846';
const CANALES_SOPORTE_IDS = [
    '1517530849334136847',
    '1517530849334136848',
    '1517530849334136849',
    '1517530849334136850',
    '1517530849334136851'
];

// Categorías oficiales de tickets
const CATEGORIA_SOPORTE_ID = '1517530850131050641';
const CATEGORIA_APELACION_ID = '1517530850353352716';
const CATEGORIA_STREAMER_ID = '1517530850353352717';
const CATEGORIA_DONACIONES_ID = '1517530850353352718';

// Referencias persistentes de los paneles en vivo
const panelRefs = {
    servicios: null, // { channelId, messageId }
    locucion: null,  // { channelId, messageId }
    tickets: null    // { channelId, messageId }
};

// Caché ligero para cuota del motor de voz neuronal (se consulta cada 5 min para no saturar)
let voiceQuotaCache = {
    checkedAt: 0,
    available: false,
    used: 0,
    limit: 0
};

function getLogoAttachment() {
    const p = path.join(__dirname, 'assets', 'logo.png');
    if (fs.existsSync(p)) {
        return new AttachmentBuilder(p, { name: 'logo.png' });
    }
    return null;
}

function isMemberStaff(member) {
    if (!member || member.user.bot) return false;
    if (member.id === '418558256840179722' || member.id === '1308814761269395527') return true;
    const gId = member.guild?.id;
    const gCfg = guildManager.getGuildConfig(gId);
    const staffRoleId = gCfg.ROLE_STAFF_ID || (guildManager.isPrimaryGuild(gId) ? ROLE_STAFF_ID : '');
    if (staffRoleId && member.roles.cache.has(staffRoleId)) return true;
    if (member.permissions.has(PermissionFlagsBits.Administrator) || member.permissions.has(PermissionFlagsBits.ManageGuild)) return true;
    return false;
}

function getGuildVoiceIds(guildId) {
    if (!guildId || guildManager.isPrimaryGuild(guildId)) {
        return { esperaId: CANAL_ESPERA_ID, soporteIds: CANALES_SOPORTE_IDS };
    }
    const gCfg = guildManager.getGuildConfig(guildId);
    const soporteIds = Array.isArray(gCfg.VOICE_SOPORTE_IDS) ? gCfg.VOICE_SOPORTE_IDS : [];
    return { esperaId: gCfg.VOICE_ESPERA_ID || '', soporteIds };
}

function getGuildTicketCats(guildId) {
    if (!guildId || guildManager.isPrimaryGuild(guildId)) {
        return {
            soporte: CATEGORIA_SOPORTE_ID,
            apelacion: CATEGORIA_APELACION_ID,
            streamer: CATEGORIA_STREAMER_ID,
            donaciones: CATEGORIA_DONACIONES_ID
        };
    }
    const gCfg = guildManager.getGuildConfig(guildId);
    return {
        soporte: gCfg.CAT_TICKET_SOPORTE_ID || '',
        apelacion: gCfg.CAT_TICKET_APELACION_ID || '',
        streamer: gCfg.CAT_TICKET_STREAMER_ID || '',
        donaciones: gCfg.CAT_TICKET_DONACIONES_ID || ''
    };
}

function makeProgressBar(used, total, size = 10, mode = 'usage') {
    const pct = total > 0 ? Math.min(1, Math.max(0, used / total)) : 0;
    const filled = Math.round(pct * size);
    let fillChar;
    if (mode === 'health') {
        // En barras de salud/carga: alto = bien (verde), bajo = mal (rojo)
        fillChar = pct >= 0.8 ? '🟩' : (pct >= 0.5 ? '🟨' : '🟥');
    } else {
        // En barras de consumo (RAM/cuota): bajo = bien (verde), alto = alerta (rojo)
        fillChar = pct >= 0.85 ? '🟥' : (pct >= 0.6 ? '🟨' : '🟩');
    }
    return fillChar.repeat(filled) + '⬛'.repeat(size - filled);
}

function formatUptime(seconds) {
    const d = Math.floor(seconds / 86400);
    const h = Math.floor((seconds % 86400) / 3600);
    const m = Math.floor((seconds % 3600) / 60);
    if (d > 0) return `${d}d ${h}h ${m}m`;
    if (h > 0) return `${h}h ${m}m`;
    return `${m}m`;
}

async function fetchVoiceQuota(force = false) {
    const now = Date.now();
    if (!force && now - voiceQuotaCache.checkedAt < 5 * 60 * 1000) {
        return voiceQuotaCache;
    }

    const key = process.env.ELEVENLABS_API_KEY;
    if (!key) {
        voiceQuotaCache = { checkedAt: now, available: false, used: 0, limit: 0 };
        return voiceQuotaCache;
    }

    try {
        const res = await fetch('https://api.elevenlabs.io/v1/user/subscription', {
            headers: { 'xi-api-key': key.trim() }
        });
        if (res.ok) {
            const data = await res.json();
            voiceQuotaCache = {
                checkedAt: now,
                available: true,
                used: Number(data.character_count || 0),
                limit: Number(data.character_limit || 10000)
            };
            return voiceQuotaCache;
        }
    } catch (e) { }

    voiceQuotaCache.checkedAt = now;
    return voiceQuotaCache;
}

async function loadPanelRefs() {
    try {
        const [pServ, pLoc, pTick] = await Promise.all([
            BotSetting.findOne({ key: 'dashboard_panel_servicios' }),
            BotSetting.findOne({ key: 'dashboard_panel_locucion' }),
            BotSetting.findOne({ key: 'dashboard_panel_tickets' })
        ]);
        if (pServ?.value?.channelId && pServ?.value?.messageId) panelRefs.servicios = pServ.value;
        if (pLoc?.value?.channelId && pLoc?.value?.messageId) panelRefs.locucion = pLoc.value;
        if (pTick?.value?.channelId && pTick?.value?.messageId) panelRefs.tickets = pTick.value;
    } catch (e) { }
}

// Resuelve un logo HTTPS (evita que Discord muestre logo.png gigante encima del embed al editar paneles)
function resolveDashboardLogo(client, guildId, guild = null) {
    const v = guildManager.resolveGuildVisuals(guildId);
    if (v.config?.LOGO_URL && /^https?:\/\//i.test(v.config.LOGO_URL)) {
        return { v, logoUrl: v.config.LOGO_URL.trim(), files: [] };
    }
    const g = guild || (guildId && client?.guilds?.cache?.get(guildId)) || null;
    const gIcon = g?.iconURL?.({ size: 256, extension: 'png' });
    if (gIcon) {
        return { v, logoUrl: gIcon, files: [] };
    }
    return { v, logoUrl: v.logoUrl || undefined, files: v.files || [] };
}

// ==========================================
// 1. DASHBOARD GENERAL DE SERVICIOS (!panel-servicios)
// ==========================================
async function buildServiciosEmbed(client, guildId = null) {
    const logoAttachment = getLogoAttachment();
    const logoUrl = logoAttachment ? 'attachment://logo.png' : undefined;

    const dbConnected = mongoose.connection.readyState === 1;
    const ping = Math.max(0, Math.round(client.ws.ping || 0));
    const uptimeStr = formatUptime(process.uptime());
    const ramMb = Math.round(process.memoryUsage().rss / 1024 / 1024);
    const ramLimitMb = 512;
    const ramPct = Math.min(100, Math.round((ramMb / ramLimitMb) * 100));
    const ramBar = makeProgressBar(ramMb, ramLimitMb, 10);

    // Consultar interruptores reales en BD
    let consultasOn = true;
    let asistenteOn = true;
    let locucionOn = true;
    try {
        const [cSet, lSet] = await Promise.all([
            BotSetting.findOne({ key: 'consultas_ai_activo' }),
            BotSetting.findOne({ key: 'locucion_espera_activo' })
        ]);
        if (cSet && cSet.value !== undefined) consultasOn = !!cSet.value;
        if (lSet && lSet.value !== undefined) locucionOn = !!lSet.value;
        if (guildId && !guildManager.isPrimaryGuild(guildId)) {
            const gCfgSrv = guildManager.getGuildConfig(guildId);
            if (typeof gCfgSrv.LOCUCION_ACTIVO === 'boolean') locucionOn = gCfgSrv.LOCUCION_ACTIVO;
        }

        if (mongoose.models.TicketConfig) {
            const aSet = await mongoose.models.TicketConfig.findOne({ key: 'asistente_activo' });
            if (aSet && aSet.value !== undefined) asistenteOn = !!aSet.value;
        }
    } catch (e) { }

    const aiCoreReady = !!process.env.GROQ_API_KEY;
    const voiceCoreReady = !!process.env.ELEVENLABS_API_KEY;
    const antiAiReady = !!(process.env.HUGGINGFACE_API_KEY || process.env.HF_TOKEN || process.env.SAPLING_API_KEY);

    const services = [
        dbConnected,
        aiCoreReady && consultasOn,
        asistenteOn,
        locucionOn,
        antiAiReady,
        true // Directos & Eventos
    ];
    const okCount = services.filter(Boolean).length;
    const healthBar = makeProgressBar(okCount, services.length, 12, 'health');
    const healthPct = Math.round((okCount / services.length) * 100);

    const { v: vSrv, logoUrl: srvLogoUrl, files: srvFiles } = resolveDashboardLogo(client, guildId);
    const embed = new EmbedBuilder()
        .setColor(vSrv.color)
        .setAuthor({
            name: `MONITOR DE SERVICIOS EN VIVO | ${vSrv.name}`,
            iconURL: srvLogoUrl
        })
        .setThumbnail(srvLogoUrl)
        .setTitle(`🖥️ ESTADO GENERAL DEL SISTEMA (${vSrv.name} CORE)`)
        .setDescription(
            `⚡ **Salud global:** ${okCount === services.length ? '🟢 `Todos los servicios operativos`' : '🟡 `Algunos servicios pausados`'}\n` +
            `${healthBar} \`${healthPct}%\` (\`${okCount}/${services.length}\` activos)\n\n` +
            `📡 **RENDIMIENTO DEL BOT:**\n` +
            `> 🟢 **Estado:** \`Online\` • **Latencia:** \`${ping} ms\` • **Activo:** \`${uptimeStr}\`\n` +
            `> 💾 **Memoria:** ${ramBar} \`${ramMb} MB\` (\`${ramPct}%\`)\n` +
            `> 🗄️ **Base de Datos:** ${dbConnected ? '🟢 `Conectada`' : '🔴 `Desconectada`'}\n\n` +
            `────────────────────────────\n\n` +
            `⚙️ **MÓDULOS Y SERVICIOS DEL SERVIDOR:**\n` +
            `> 🧠 **Consultas de Normativa IA:** ${aiCoreReady ? (consultasOn ? '🟢 `Operativo`' : '🔴 `Pausado`') : '🔴 `Sin conexión`'}\n` +
            `> 🎫 **Asistente Virtual de Tickets:** ${asistenteOn ? '🟢 `Operativo`' : '🔴 `Pausado`'}\n` +
            `> 🎙️ **Sistema de Locución y Soporte:** ${locucionOn ? '🟢 `Operativo`' : '🔴 `Pausado`'}\n` +
            `> 🎤 **Motor de Voz Neuronal:** ${voiceCoreReady ? '🟢 `Neuronal Activo`' : '🟡 `Modo Estándar`'}\n` +
            `> 🛡️ **Auditoría Anti-IA (Whitelist):** ${antiAiReady ? '🟢 `Operativo`' : '🟡 `Modo Local`'}\n` +
            `> 📢 **Eventos, Directos y Sanciones:** 🟢 \`Operativo\``
        )
        .setFooter({
            text: `${vSrv.name} • Auto-actualización cada 60s`,
            iconURL: srvLogoUrl
        })
        .setTimestamp();

    return { embed, files: srvFiles, logoAttachment: srvFiles[0] || null };
}

// ==========================================
// 2. DASHBOARD DE LOCUCIÓN Y VOZ (!panel-locucion)
// ==========================================
async function buildLocucionEmbed(client, guild, forceQuota = false) {
    const logoAttachment = getLogoAttachment();
    const logoUrl = logoAttachment ? 'attachment://logo.png' : undefined;

    let locucionOn = true;
    let intervaloMin = 0.5;
    let audioStatuses = [];

    try {
        const [activoSet, tiempoSet] = await Promise.all([
            BotSetting.findOne({ key: 'locucion_espera_activo' }),
            BotSetting.findOne({ key: 'locucion_espera_minutos' })
        ]);
        if (activoSet && activoSet.value !== undefined) locucionOn = !!activoSet.value;
        if (tiempoSet && tiempoSet.value !== undefined) intervaloMin = Number(tiempoSet.value) || 0.5;
        if (guild && !guildManager.isPrimaryGuild(guild.id)) {
            const gCfgLoc = guildManager.getGuildConfig(guild.id);
            if (typeof gCfgLoc.LOCUCION_ACTIVO === 'boolean') locucionOn = gCfgLoc.LOCUCION_ACTIVO;
            const gMin = Number(gCfgLoc.LOCUCION_ESPERA_MINUTOS);
            if (!isNaN(gMin) && gMin > 0) intervaloMin = gMin;
        }

        const audioNames = [
            { key: 'espera_soporte', emoji: '🔔', label: 'Aviso Staff 1 (Espera)' },
            { key: 'aviso_2', emoji: '⏰', label: 'Aviso Staff 2 (Recordatorio)' },
            { key: 'locucion_de_esperas', emoji: '👋', label: 'Locución Usuarios (Bienvenida)' },
            { key: 'sancion_staffs', emoji: '🚨', label: 'Aviso 3 (Sanción Staff)' },
            { key: 'sala_de_staffs', emoji: '💬', label: 'Locución Sala de Charla' }
        ];

        if (mongoose.models.AudioAlert) {
            const docs = await mongoose.models.AudioAlert.find({}, { name: 1, size: 1 }).lean();
            const foundMap = new Map(docs.map(d => [d.name, d.size || 1]));
            audioStatuses = audioNames.map(a => ({
                emoji: a.emoji,
                label: a.label,
                loaded: foundMap.has(a.key)
            }));
        } else {
            audioStatuses = audioNames.map(a => ({ emoji: a.emoji, label: a.label, loaded: false }));
        }
    } catch (e) { }

    // Contar usuarios esperando y staffs en salas de soporte en tiempo real (aislado por servidor)
    const { esperaId, soporteIds } = getGuildVoiceIds(guild?.id);
    let usersWaiting = 0;
    let staffsInSupport = 0;
    let botInVoice = false;
    try {
        if (guild) {
            if (esperaId) {
                const esperaCh = guild.channels.cache.get(esperaId) || await guild.channels.fetch(esperaId).catch(() => null);
                if (esperaCh && esperaCh.members) {
                    usersWaiting = esperaCh.members.filter(m => !m.user.bot).size;
                    if (esperaCh.members.has(client.user.id)) botInVoice = true;
                }
            }
            for (const supId of soporteIds) {
                const supCh = guild.channels.cache.get(supId);
                if (supCh && supCh.members) {
                    staffsInSupport += supCh.members.filter(m => !m.user.bot).size;
                    if (supCh.members.has(client.user.id)) botInVoice = true;
                }
            }
        }
    } catch (e) { }

    const loadedCount = audioStatuses.filter(a => a.loaded).length;
    const totalAudios = audioStatuses.length || 5;
    const audioBar = makeProgressBar(loadedCount, totalAudios, 10, 'health');
    const audioPct = Math.round((loadedCount / totalAudios) * 100);
    const audioLines = audioStatuses.map(a => `> ${a.emoji} **${a.label}:** ${a.loaded ? '🟢 `Activo`' : '🔴 `Inactivo`'}`).join('\n');

    // Cuota del motor de voz neuronal (sin mencionar proveedor)
    const quota = await fetchVoiceQuota(forceQuota);
    let voiceBlock = `> 🟡 **Motor de Voz Neuronal:** \`Modo Estándar\``;
    if (quota.available && quota.limit > 0) {
        const rem = Math.max(0, quota.limit - quota.used);
        const qPct = Math.min(100, Math.round((quota.used / quota.limit) * 100));
        const qBar = makeProgressBar(quota.used, quota.limit, 10, 'usage');
        voiceBlock =
            `**Motor de Voz Neuronal (Entrevistas)** — 🟢 \`Operativo\`\n` +
            `${qBar} \`${qPct}%\`\n` +
            `> 🔊 Usados: \`${quota.used.toLocaleString('es-ES')}\` / \`${quota.limit.toLocaleString('es-ES')}\` car. • Quedan: \`${rem.toLocaleString('es-ES')}\``;
    }

    const { v: vLoc, logoUrl: locLogoUrl, files: locFiles } = resolveDashboardLogo(client, guild?.id, guild);
    const embed = new EmbedBuilder()
        .setColor(vLoc.color)
        .setAuthor({
            name: `MONITOR DE LOCUCIÓN Y VOZ EN VIVO | ${vLoc.name}`,
            iconURL: locLogoUrl
        })
        .setThumbnail(locLogoUrl)
        .setTitle('🎙️ SISTEMA DE LOCUCIÓN Y SALAS DE SOPORTE')
        .setDescription(
            `🔊 **Estado del sistema:** ${locucionOn ? '🟢 `ACTIVADO`' : '🔴 `PAUSADO`'} • **Intervalo:** \`${Math.round(intervaloMin * 60)}s\`\n\n` +
            `🎧 **Actividad actual:** ${botInVoice ? '🔊 `Reproduciendo locución`' : '🟢 `En guardia (Listo)`'}\n\n` +
            `👥 **SALAS DE SOPORTE EN TIEMPO REAL:**\n` +
            `> ⏳ **En Espera de Soporte:** \`${usersWaiting}\` usuario(s)\n` +
            `> 🛡️ **En Salas de Soporte (1-5):** \`${staffsInSupport}\` miembro(s)\n\n` +
            `────────────────────────────\n\n` +
            `🎵 **AUDIOS DEL SISTEMA (${loadedCount}/${totalAudios}):**\n` +
            `${audioBar} \`${audioPct}%\`\n` +
            `${audioLines}\n\n` +
            `────────────────────────────\n\n` +
            `${voiceBlock}`
        )
        .setFooter({
            text: `${vLoc.name} • Actualización en tiempo real`,
            iconURL: locLogoUrl
        })
        .setTimestamp();

    return { embed, files: locFiles, logoAttachment: locFiles[0] || null };
}

// ==========================================
// 3. DASHBOARD DE TICKETS (!panel-tickets)
// ==========================================
async function buildTicketsEmbed(guild, { includeChannel = null, excludeChannelId = null } = {}) {
    const logoAttachment = getLogoAttachment();
    const logoUrl = logoAttachment ? 'attachment://logo.png' : undefined;

    let asistenteOn = true;
    let totalSummarized = 0;
    let totalSolved = 0;
    let knowledgeCount = 0;
    let closedLogsCount = 0;

    const gId = guild?.id;
    const isPrimary = !gId || guildManager.isPrimaryGuild(gId);
    const advCats = guild ? ticketSystem.getGuildTicketCategories(guild) : {};
    const hasAdvTicketSystem = !isPrimary || Object.values(advCats).some(Boolean);

    try {
        if (mongoose.models.TicketConfig) {
            const aSet = await mongoose.models.TicketConfig.findOne({ key: 'asistente_activo' });
            if (aSet && aSet.value !== undefined) asistenteOn = !!aSet.value;
        }
        if (isPrimary) {
            if (mongoose.models.TicketSession) {
                [totalSummarized, totalSolved] = await Promise.all([
                    mongoose.models.TicketSession.countDocuments({ status: 'summarized' }),
                    mongoose.models.TicketSession.countDocuments({ status: 'solved' })
                ]);
            }
            if (mongoose.models.TicketKnowledge) {
                knowledgeCount = await mongoose.models.TicketKnowledge.countDocuments({});
            }
            if (hasAdvTicketSystem && mongoose.connection.readyState === 1) {
                const PrimaryLogModel = mongoose.models.AdvTicketLog || mongoose.model('AdvTicketLog', ticketSystem.ticketLogSchema);
                closedLogsCount = await PrimaryLogModel.countDocuments({}).catch(() => 0);
            }
        } else if (mongoose.connection.readyState === 1) {
            const GuildSessionModel = guildManager.getGuildModel(gId, 'TicketSession', new mongoose.Schema({ status: String }, { strict: false }));
            const GuildKnowledgeModel = guildManager.getGuildModel(gId, 'TicketKnowledge', new mongoose.Schema({ response: String }, { strict: false }));
            const GuildLogModel = guildManager.getGuildModel(gId, 'AdvTicketLog', ticketSystem.ticketLogSchema);
            [totalSummarized, totalSolved, knowledgeCount, closedLogsCount] = await Promise.all([
                GuildSessionModel.countDocuments({ status: 'summarized' }).catch(() => 0),
                GuildSessionModel.countDocuments({ status: 'solved' }).catch(() => 0),
                GuildKnowledgeModel.countDocuments({}).catch(() => 0),
                GuildLogModel.countDocuments({}).catch(() => 0)
            ]);
        }
    } catch (e) { }

    // Estadísticas en vivo del sistema de Whitelist (conectado a whitelistSystem.js)
    const wlStats = gId
        ? await whitelistSystem.getWhitelistStats(gId).catch(() => ({ pending: 0, approved: 0, denied: 0, total: 0 }))
        : { pending: 0, approved: 0, denied: 0, total: 0 };
    const wlSettings = gId ? whitelistSystem.getGuildWlSettings(gId) : {};
    const showWhitelistBlock = isPrimary || wlStats.total > 0 || !!wlSettings.panelMessageId;

    // Construir mapa exacto de canales de texto abiertos ahora mismo (excluyendo tickets en cierre y canal recién borrado,
    // e incluyendo al instante un canal recién creado aunque la caché aún esté sincronizando)
    const closingSet = ticketSystem.closingTicketChannelIds || new Set();
    const liveChannels = new Map();
    if (guild) {
        for (const ch of guild.channels.cache.values()) {
            if (ch.type !== 0) continue;
            if (excludeChannelId && ch.id === excludeChannelId) continue;
            if (closingSet.has(ch.id)) continue;
            liveChannels.set(ch.id, ch.parentId || null);
        }
    }
    if (includeChannel && includeChannel.id && includeChannel.id !== excludeChannelId && !closingSet.has(includeChannel.id)) {
        liveChannels.set(includeChannel.id, includeChannel.parentId || null);
    }

    const countInCategory = (catId) => {
        if (!catId) return 0;
        let n = 0;
        for (const pId of liveChannels.values()) {
            if (pId === catId) n++;
        }
        return n;
    };

    let totalOpen = 0;
    let breakdownLines = '';

    // En Vallecas RP mantiene sus 4 categorías actuales hasta que se configuren las nuevas categorías (!setcat-ticket);
    // en cuanto se configuren y se pulse "Actualizar ahora" (o cambie un ticket), pasa automáticamente al formato completo tipo VilaCity.
    if (!hasAdvTicketSystem) {
        const cats = getGuildTicketCats(gId);
        const cSoporte = countInCategory(cats.soporte);
        const cApelacion = countInCategory(cats.apelacion);
        const cStreamer = countInCategory(cats.streamer);
        const cDonaciones = countInCategory(cats.donaciones);
        totalOpen = cSoporte + cApelacion + cStreamer + cDonaciones;
        breakdownLines =
            `> 🛠️ **Soporte:** \`${cSoporte}\` abierto(s)\n` +
            `> 🔨 **Apelaciones de Baneo:** \`${cApelacion}\` abierto(s)\n` +
            `> 🎬 **Creadores de Contenido:** \`${cStreamer}\` abierto(s)\n` +
            `> 💎 **Donaciones:** \`${cDonaciones}\` abierto(s)`;
    } else {
        const lines = [];
        for (const t of ticketSystem.TICKET_TYPES) {
            const count = countInCategory(advCats[t.key]);
            totalOpen += count;
            lines.push(`> ${t.emoji} **${t.label}:** \`${count}\` abierto(s)`);
        }
        breakdownLines = lines.join('\n');
    }

    // Añadir la categoría de Whitelist justo debajo de las demás categorías de tickets
    if (showWhitelistBlock) {
        breakdownLines += `\n> 📋 **Whitelist (WL):** \`${wlStats.pending}\` abierta(s)`;
    }

    const { v: vTk, logoUrl: tkLogoUrl, files: tkFiles } = resolveDashboardLogo(null, gId, guild);

    const historyLines = !hasAdvTicketSystem
        ? (
            `> 📨 **Resúmenes preparados al Staff:** \`${totalSummarized}\`\n` +
            `> ✅ **Resueltos por el Asistente:** \`${totalSolved}\`\n` +
            `> 🧠 **Base de conocimiento:** \`${knowledgeCount}\` entradas`
        )
        : (
            `> 🔒 **Tickets cerrados (Logs):** \`${closedLogsCount}\`\n` +
            `> 📨 **Resúmenes preparados al Staff:** \`${totalSummarized}\`\n` +
            `> ✅ **Resueltos por el Asistente:** \`${totalSolved}\`\n` +
            `> 🧠 **Base de conocimiento:** \`${knowledgeCount}\` entradas`
        );

    const wlCounterSection = showWhitelistBlock
        ? (
            `\n\n────────────────────────────\n\n` +
            `📋 **CONTADOR DE WHITELIST (EN VIVO):**\n` +
            `> ⏳ **WL abiertas (pendientes):** \`${wlStats.pending}\`\n` +
            `> 📨 **WL enviadas totales:** \`${wlStats.total}\`\n` +
            `> ✅ **WL Aprobadas:** \`${wlStats.approved}\`\n` +
            `> ❌ **WL Denegadas:** \`${wlStats.denied}\``
        )
        : '';

    const embed = new EmbedBuilder()
        .setColor(vTk.color)
        .setAuthor({
            name: `MONITOR DE TICKETS EN VIVO | ${vTk.name}`,
            iconURL: tkLogoUrl
        })
        .setThumbnail(tkLogoUrl)
        .setTitle('🎫 ASISTENTE VIRTUAL Y COLA DE TICKETS')
        .setDescription(
            `🤖 **Asistente de Tickets:** ${asistenteOn ? '🟢 `ACTIVADO`' : '🔴 `PAUSADO`'}\n\n` +
            `📂 **Tickets abiertos ahora mismo:** \`${totalOpen}\` en total` +
            (showWhitelistBlock ? ` • 📋 **WL abiertas:** \`${wlStats.pending}\`` : '') + `\n\n` +
            `📋 **DESGLOSE POR CATEGORÍA (EN VIVO):**\n` +
            `${breakdownLines}${wlCounterSection}\n\n` +
            `────────────────────────────\n\n` +
            `📈 **HISTÓRICO DEL ASISTENTE Y TICKETS:**\n` +
            `${historyLines}`
        )
        .setFooter({
            text: `${vTk.name} • Actualización en tiempo real`,
            iconURL: tkLogoUrl
        })
        .setTimestamp();

    return { embed, files: tkFiles, logoAttachment: tkFiles[0] || null };
}

function buildRefreshRow(customId) {
    return new ActionRowBuilder().addComponents(
        new ButtonBuilder()
            .setCustomId(customId)
            .setLabel('Actualizar ahora')
            .setStyle(ButtonStyle.Secondary)
            .setEmoji('🔄')
    );
}

// Lista en memoria + persistida de paneles de tickets activos (soporta múltiples monitores en el mismo servidor)
function getTicketPanelRefsForGuild(guildId) {
    const out = [];
    const seen = new Set();
    const pushRef = (ref) => {
        if (!ref || !ref.channelId || !ref.messageId) return;
        const k = `${ref.channelId}:${ref.messageId}`;
        if (seen.has(k)) return;
        seen.add(k);
        out.push({ channelId: String(ref.channelId), messageId: String(ref.messageId) });
    };
    if (guildManager.isPrimaryGuild(guildId)) {
        pushRef(panelRefs.tickets);
    }
    const gCfg = guildManager.getGuildConfig(guildId) || {};
    pushRef(gCfg.DASH_PANEL_TICKETS);
    if (Array.isArray(gCfg.DASH_PANEL_TICKETS_LIST)) {
        for (const r of gCfg.DASH_PANEL_TICKETS_LIST) pushRef(r);
    }
    return out;
}

async function registerTicketPanelRef(guildId, channelId, messageId) {
    const newRef = { channelId: String(channelId), messageId: String(messageId) };
    if (guildManager.isPrimaryGuild(guildId)) {
        panelRefs.tickets = newRef;
        await BotSetting.findOneAndUpdate(
            { key: 'dashboard_panel_tickets' },
            { key: 'dashboard_panel_tickets', value: newRef },
            { upsert: true }
        ).catch(() => {});
    }
    const existing = getTicketPanelRefsForGuild(guildId)
        .filter(r => !(r.channelId === newRef.channelId && r.messageId === newRef.messageId));
    const nextList = [newRef, ...existing].slice(0, 5);
    await guildManager.updateGuildConfig(guildId, 'DASH_PANEL_TICKETS', newRef).catch(() => {});
    await guildManager.updateGuildConfig(guildId, 'DASH_PANEL_TICKETS_LIST', nextList).catch(() => {});
}

async function pruneDeletedTicketPanelRef(guildId, ref) {
    if (!guildId || !ref) return;
    const gCfg = guildManager.getGuildConfig(guildId) || {};
    const list = Array.isArray(gCfg.DASH_PANEL_TICKETS_LIST) ? gCfg.DASH_PANEL_TICKETS_LIST : [];
    const filtered = list.filter(r => !(r && r.channelId === ref.channelId && r.messageId === ref.messageId));
    if (filtered.length !== list.length) {
        await guildManager.updateGuildConfig(guildId, 'DASH_PANEL_TICKETS_LIST', filtered).catch(() => {});
    }
    if (gCfg.DASH_PANEL_TICKETS && gCfg.DASH_PANEL_TICKETS.channelId === ref.channelId && gCfg.DASH_PANEL_TICKETS.messageId === ref.messageId) {
        await guildManager.updateGuildConfig(guildId, 'DASH_PANEL_TICKETS', filtered[0] || null).catch(() => {});
    }
}

// Auto-descubre cualquier mensaje de Monitor de Tickets del bot en los canales de dashboards/tickets del servidor
// (soluciona al instante si el panel estaba en otro canal como el de dashboards o si el ref antiguo fue borrado)
const lastDiscoveryByGuild = new Map();
async function autoDiscoverTicketMonitors(client, guild, { force = false } = {}) {
    if (!client?.user || !guild) return [];
    const gId = guild.id;
    const now = Date.now();
    if (!force && (now - (lastDiscoveryByGuild.get(gId) || 0)) < 60 * 1000) return [];
    lastDiscoveryByGuild.set(gId, now);

    const gCfg = guildManager.getGuildConfig(gId) || {};
    const candidateChannelIds = new Set();
    for (const ref of [gCfg.DASH_PANEL_TICKETS, gCfg.DASH_PANEL_SERVICIOS, gCfg.DASH_PANEL_LOCUCION, gCfg.DASH_PANEL_TOKENS, ...(Array.isArray(gCfg.DASH_PANEL_TICKETS_LIST) ? gCfg.DASH_PANEL_TICKETS_LIST : [])]) {
        if (ref?.channelId) candidateChannelIds.add(String(ref.channelId));
    }
    if (guildManager.isPrimaryGuild(gId)) {
        for (const ref of [panelRefs.tickets, panelRefs.servicios, panelRefs.locucion]) {
            if (ref?.channelId) candidateChannelIds.add(String(ref.channelId));
        }
    }
    if (gCfg.CHANNEL_TICKETS_ID) candidateChannelIds.add(String(gCfg.CHANNEL_TICKETS_ID));

    // También incluir cualquier canal cuyo nombre contenga monitor/estado/dashboard/panel/bot/tickets-log
    for (const ch of guild.channels.cache.values()) {
        if (ch.type !== 0) continue;
        if (/monitor|estado|dashboard|panel|status|vantex/i.test(ch.name || '')) {
            candidateChannelIds.add(ch.id);
        }
    }

    const foundRefs = [];
    for (const chId of candidateChannelIds) {
        try {
            const ch = guild.channels.cache.get(chId) || await guild.channels.fetch(chId).catch(() => null);
            if (!ch || !ch.isTextBased()) continue;
            const msgs = await ch.messages.fetch({ limit: 25 }).catch(() => null);
            if (!msgs) continue;
            for (const m of msgs.values()) {
                if (m.author?.id !== client.user.id) continue;
                const hasTicketBtn = (m.components || []).some(row =>
                    (row.components || []).some(c => c.customId === 'btn_dash_refresh_tickets')
                );
                const hasTicketAuthor = (m.embeds || []).some(e =>
                    String(e.author?.name || '').includes('MONITOR DE TICKETS EN VIVO')
                );
                if (hasTicketBtn || hasTicketAuthor) {
                    foundRefs.push({ channelId: ch.id, messageId: m.id });
                    await registerTicketPanelRef(gId, ch.id, m.id);
                }
            }
        } catch (_) {}
    }
    return foundRefs;
}

async function editPanelByRef(client, type, ref, extraOpts = {}) {
    if (!ref || !ref.channelId || !ref.messageId) return;
    try {
        const ch = client.channels.cache.get(ref.channelId) || await client.channels.fetch(ref.channelId).catch(() => null);
        if (!ch || !ch.isTextBased()) return;
        let msg;
        try {
            msg = await ch.messages.fetch(ref.messageId);
        } catch (fetchErr) {
            if (type === 'tickets' && fetchErr?.code === 10008 && ch.guild) {
                pruneDeletedTicketPanelRef(ch.guild.id, ref).catch(() => {});
            }
            return;
        }
        if (!msg) return;

        let built;
        let btnId;
        if (type === 'servicios') {
            built = await buildServiciosEmbed(client, ch.guild?.id);
            btnId = 'btn_dash_refresh_servicios';
        } else if (type === 'locucion') {
            built = await buildLocucionEmbed(client, ch.guild, false);
            btnId = 'btn_dash_refresh_locucion';
        } else {
            built = await buildTicketsEmbed(ch.guild, extraOpts);
            btnId = 'btn_dash_refresh_tickets';
        }

        const usesAtt = JSON.stringify(built.embed.toJSON()).includes('attachment://');
        const editPayload = {
            embeds: [built.embed],
            components: [buildRefreshRow(btnId)]
        };
        if (usesAtt && Array.isArray(built.files) && built.files.length > 0) {
            editPayload.files = built.files;
        } else if (!usesAtt) {
            editPayload.attachments = [];
        }
        await msg.edit(editPayload);
        return true;
    } catch (e) {
        if (type === 'tickets' && e?.code === 10008 && ref?.channelId) {
            const ch = client.channels.cache.get(ref.channelId);
            if (ch?.guild) pruneDeletedTicketPanelRef(ch.guild.id, ref).catch(() => {});
        } else {
            console.error(`⚠️ [DASHBOARDS] Error en editPanelByRef(${type}, ${ref.channelId}/${ref.messageId}):`, e.message);
        }
        return false;
    }
}

async function editSavedPanel(client, type, targetGuildId = null, extraOpts = {}) {
    const cfgKey = type === 'servicios'
        ? 'DASH_PANEL_SERVICIOS'
        : (type === 'locucion' ? 'DASH_PANEL_LOCUCION' : 'DASH_PANEL_TICKETS');

    if (type === 'tickets') {
        if (targetGuildId) {
            let refs = getTicketPanelRefsForGuild(targetGuildId);
            if (refs.length === 0) {
                const g = client.guilds.cache.get(String(targetGuildId));
                if (g) {
                    await autoDiscoverTicketMonitors(client, g, { force: false });
                    refs = getTicketPanelRefsForGuild(targetGuildId);
                }
            }
            const results = await Promise.all(refs.map(ref => editPanelByRef(client, 'tickets', ref, extraOpts)));
            // Si todos los refs guardados estaban borrados o ninguno se editó, auto-descubrir y reintentar 1 vez
            if (results.every(r => r !== true)) {
                const g = client.guilds.cache.get(String(targetGuildId));
                if (g) {
                    const discovered = await autoDiscoverTicketMonitors(client, g, { force: false });
                    if (discovered.length > 0) {
                        await Promise.all(discovered.map(ref => editPanelByRef(client, 'tickets', ref, extraOpts)));
                    }
                }
            }
            return;
        }
        for (const guild of client.guilds.cache.values()) {
            const refs = getTicketPanelRefsForGuild(guild.id);
            if (refs.length > 0) {
                await Promise.all(refs.map(ref => editPanelByRef(client, 'tickets', ref, extraOpts)));
            }
        }
        return;
    }

    if (targetGuildId) {
        if (guildManager.isPrimaryGuild(targetGuildId)) {
            await editPanelByRef(client, type, panelRefs[type], extraOpts);
        } else {
            const gCfg = guildManager.getGuildConfig(targetGuildId);
            await editPanelByRef(client, type, gCfg[cfgKey], extraOpts);
        }
        return;
    }

    // Actualizar Vallecas RP (principal)
    await editPanelByRef(client, type, panelRefs[type], extraOpts);

    // Actualizar TODOS los servidores secundarios que tengan este panel fijado
    for (const guild of client.guilds.cache.values()) {
        if (guildManager.isPrimaryGuild(guild.id)) continue;
        const gCfg = guildManager.getGuildConfig(guild.id);
        if (gCfg[cfgKey]) {
            await editPanelByRef(client, type, gCfg[cfgKey], extraOpts);
        }
    }
}

// Ejecutor INSTANTÁNEO (0ms) sin pérdida de eventos: si ya hay una edición en vuelo, encola exactamente 1 re-ejecución inmediata al terminar
const inFlightPanels = new Set();
const pendingPanelOpts = new Map();
async function triggerPanelInstant(client, type, guildId, extraOpts = {}) {
    if (!client.isReady()) return;
    const key = `${type}:${guildId || 'all'}`;
    if (inFlightPanels.has(key)) {
        pendingPanelOpts.set(key, extraOpts);
        return;
    }
    inFlightPanels.add(key);
    try {
        await editSavedPanel(client, type, guildId, extraOpts);
    } finally {
        inFlightPanels.delete(key);
        if (pendingPanelOpts.has(key)) {
            const nextOpts = pendingPanelOpts.get(key);
            pendingPanelOpts.delete(key);
            triggerPanelInstant(client, type, guildId, nextOpts);
        }
    }
}

const debounceTimers = new Map();
function schedulePanelUpdate(client, type, delayMs = 2000, guildId = null, extraOpts = {}) {
    if (delayMs <= 0) {
        triggerPanelInstant(client, type, guildId, extraOpts);
        return;
    }
    const timerKey = `${type}:${guildId || 'all'}`;
    if (debounceTimers.has(timerKey)) clearTimeout(debounceTimers.get(timerKey));
    debounceTimers.set(timerKey, setTimeout(() => {
        debounceTimers.delete(timerKey);
        triggerPanelInstant(client, type, guildId, extraOpts);
    }, delayMs));
}

module.exports = function initStatusDashboards(client) {
    loadPanelRefs();
    console.log('📊 [DASHBOARDS] Sistema de paneles en tiempo real multi-servidor cargado (!panel-servicios, !panel-locucion, !panel-tickets).');

    // Actualización INSTANTÁNEA de !panel-locucion cuando alguien entra o sale de salas de soporte / espera (en cualquier servidor)
    client.on('voiceStateUpdate', (oldState, newState) => {
        const gId = newState.guild?.id || oldState.guild?.id;
        if (!gId) return;
        const { esperaId, soporteIds } = getGuildVoiceIds(gId);
        const watched = new Set([esperaId, ...soporteIds].filter(Boolean));
        if (watched.has(oldState.channelId) || watched.has(newState.channelId)) {
            schedulePanelUpdate(client, 'locucion', 1500, gId);
        }
    });

    // Hook directo para que ticketSystem.js refresque el Monitor EN 0ms al abrir/cerrar un ticket
    client.notifyTicketMonitor = (guildId, opts = {}) => {
        triggerPanelInstant(client, 'tickets', guildId, opts || {});
    };

    const getAllWatchedTicketCats = (guild) => {
        const legacyCats = getGuildTicketCats(guild.id);
        const advCats = ticketSystem.getGuildTicketCategories(guild);
        return new Set([
            legacyCats.soporte, legacyCats.apelacion, legacyCats.streamer, legacyCats.donaciones,
            ...Object.values(advCats)
        ].filter(Boolean));
    };

    // Actualización INSTANTÁNEA (0ms) de !panel-tickets cuando se abre, cierra o mueve un ticket (en cualquier servidor)
    client.on('channelCreate', (channel) => {
        if (!channel || channel.type !== 0 || !channel.guild) return;
        if (getAllWatchedTicketCats(channel.guild).has(channel.parentId)) {
            triggerPanelInstant(client, 'tickets', channel.guild.id, {
                includeChannel: { id: channel.id, parentId: channel.parentId }
            });
        }
    });
    client.on('channelDelete', (channel) => {
        if (!channel || channel.type !== 0 || !channel.guild) return;
        if (getAllWatchedTicketCats(channel.guild).has(channel.parentId)) {
            triggerPanelInstant(client, 'tickets', channel.guild.id, {
                excludeChannelId: channel.id
            });
        }
    });
    client.on('channelUpdate', (oldChannel, newChannel) => {
        if (!newChannel || newChannel.type !== 0 || !newChannel.guild) return;
        if (oldChannel?.parentId === newChannel.parentId) return;
        const watched = getAllWatchedTicketCats(newChannel.guild);
        if (watched.has(oldChannel?.parentId) || watched.has(newChannel.parentId)) {
            triggerPanelInstant(client, 'tickets', newChannel.guild.id, {});
        }
    });

    // Sincronización y auto-descubrimiento inicial al arrancar el bot (encuentra automáticamente los monitores activos en cada servidor)
    const runStartupDiscoveryAndSync = async () => {
        if (!client.isReady()) return;
        for (const guild of client.guilds.cache.values()) {
            await autoDiscoverTicketMonitors(client, guild, { force: true }).catch(() => {});
        }
        await editSavedPanel(client, 'tickets').catch(() => {});
        await editSavedPanel(client, 'locucion').catch(() => {});
        await editSavedPanel(client, 'servicios').catch(() => {});
    };
    if (client.isReady()) {
        setTimeout(() => runStartupDiscoveryAndSync(), 6000);
    } else {
        client.once('ready', () => setTimeout(() => runStartupDiscoveryAndSync(), 6000));
    }

    // Respaldo periódico cada 60s (actualiza RAM, latencia, uptime y sincroniza todo sin rate limits)
    setInterval(() => {
        if (!client.isReady()) return;
        editSavedPanel(client, 'servicios');
        editSavedPanel(client, 'locucion');
        editSavedPanel(client, 'tickets');
    }, 60 * 1000);

    client.on('messageCreate', async (message) => {
        try {
            if (message.author.bot || !message.guild) return;
            const contentLower = message.content.trim().toLowerCase();
            if (!contentLower.startsWith('!')) return;

            const isStaff = isMemberStaff(message.member);

            // 1. !panel-servicios
            if (['!panel-servicios', '!panelservicios', '!servicios', '!panel-bot'].includes(contentLower)) {
                if (!isStaff) return;
                await message.delete().catch(() => {});
                const gId = message.guild.id;
                const { embed, files } = await buildServiciosEmbed(client, gId);
                const sent = await message.channel.send({
                    embeds: [embed],
                    files: files || [],
                    components: [buildRefreshRow('btn_dash_refresh_servicios')]
                }).catch(() => null);

                if (sent && guildManager.isPrimaryGuild(gId)) {
                    panelRefs.servicios = { channelId: sent.channel.id, messageId: sent.id };
                    await BotSetting.findOneAndUpdate(
                        { key: 'dashboard_panel_servicios' },
                        { key: 'dashboard_panel_servicios', value: panelRefs.servicios },
                        { upsert: true }
                    ).catch(() => {});
                } else if (sent) {
                    await guildManager.updateGuildConfig(gId, 'DASH_PANEL_SERVICIOS', { channelId: sent.channel.id, messageId: sent.id }, message.guild.name).catch(() => {});
                }
                return;
            }

            // 2. !panel-locucion
            if (['!panel-locucion', '!panellocucion', '!panel-voz', '!panelvoz'].includes(contentLower)) {
                if (!isStaff) return;
                await message.delete().catch(() => {});
                const gId = message.guild.id;
                const { embed, files } = await buildLocucionEmbed(client, message.guild, true);
                const sent = await message.channel.send({
                    embeds: [embed],
                    files: files || [],
                    components: [buildRefreshRow('btn_dash_refresh_locucion')]
                }).catch(() => null);

                if (sent && guildManager.isPrimaryGuild(gId)) {
                    panelRefs.locucion = { channelId: sent.channel.id, messageId: sent.id };
                    await BotSetting.findOneAndUpdate(
                        { key: 'dashboard_panel_locucion' },
                        { key: 'dashboard_panel_locucion', value: panelRefs.locucion },
                        { upsert: true }
                    ).catch(() => {});
                } else if (sent) {
                    await guildManager.updateGuildConfig(gId, 'DASH_PANEL_LOCUCION', { channelId: sent.channel.id, messageId: sent.id }, message.guild.name).catch(() => {});
                }
                return;
            }

            // 3. !panel-tickets
            if (['!panel-tickets', '!paneltickets', '!panel-tickets-monitor', '!monitortickets'].includes(contentLower)) {
                if (!isStaff) return;
                await message.delete().catch(() => {});
                const gId = message.guild.id;
                const { embed, files } = await buildTicketsEmbed(message.guild);
                const sent = await message.channel.send({
                    embeds: [embed],
                    files: files || [],
                    components: [buildRefreshRow('btn_dash_refresh_tickets')]
                }).catch(() => null);

                if (sent) {
                    await registerTicketPanelRef(gId, sent.channel.id, sent.id);
                }
                return;
            }
        } catch (err) {
            console.error('⚠️ [DASHBOARDS messageCreate Error]:', err.message);
        }
    });

    client.on('interactionCreate', async (interaction) => {
        try {
            if (!interaction.isButton()) return;
            const id = interaction.customId;
            if (!id.startsWith('btn_dash_refresh_')) return;

            if (!isMemberStaff(interaction.member)) {
                return interaction.reply({ content: '⛔ Solo el Staff puede actualizar este panel.', ephemeral: true });
            }

            let built;
            let panelType = null;
            let cfgKey = null;
            let settingKey = null;
            if (id === 'btn_dash_refresh_servicios') {
                built = await buildServiciosEmbed(client, interaction.guild?.id);
                panelType = 'servicios';
                cfgKey = 'DASH_PANEL_SERVICIOS';
                settingKey = 'dashboard_panel_servicios';
            } else if (id === 'btn_dash_refresh_locucion') {
                built = await buildLocucionEmbed(client, interaction.guild, true);
                panelType = 'locucion';
                cfgKey = 'DASH_PANEL_LOCUCION';
                settingKey = 'dashboard_panel_locucion';
            } else if (id === 'btn_dash_refresh_tickets') {
                built = await buildTicketsEmbed(interaction.guild);
                panelType = 'tickets';
                cfgKey = 'DASH_PANEL_TICKETS';
                settingKey = 'dashboard_panel_tickets';
            } else {
                return;
            }

            // Auto-vincular este mensaje como panel en vivo activo del servidor (soporta múltiples paneles de tickets)
            if (panelType && interaction.guild && interaction.message) {
                const gId = interaction.guild.id;
                const newRef = { channelId: interaction.channelId, messageId: interaction.message.id };
                if (panelType === 'tickets') {
                    registerTicketPanelRef(gId, newRef.channelId, newRef.messageId).catch(() => {});
                } else if (guildManager.isPrimaryGuild(gId)) {
                    const cur = panelRefs[panelType];
                    if (!cur || cur.channelId !== newRef.channelId || cur.messageId !== newRef.messageId) {
                        panelRefs[panelType] = newRef;
                        BotSetting.findOneAndUpdate(
                            { key: settingKey },
                            { key: settingKey, value: newRef },
                            { upsert: true }
                        ).catch(() => {});
                    }
                } else {
                    const gCfg = guildManager.getGuildConfig(gId);
                    const cur = gCfg[cfgKey];
                    if (!cur || cur.channelId !== newRef.channelId || cur.messageId !== newRef.messageId) {
                        guildManager.updateGuildConfig(gId, cfgKey, newRef).catch(() => {});
                    }
                }
            }

            const usesAtt = JSON.stringify(built.embed.toJSON()).includes('attachment://');
            const updatePayload = {
                embeds: [built.embed],
                components: [buildRefreshRow(id)]
            };
            if (!usesAtt) {
                updatePayload.attachments = [];
            }
            await interaction.update(updatePayload).catch(() => {});
        } catch (err) {
            console.error('⚠️ [DASHBOARDS interactionCreate Error]:', err.message);
        }
    });

    // Cargar módulo independiente de Verificación Multi-Servidor (verificacion.js)
    try {
        const initVerificacion = require('./verificacion');
        initVerificacion(client);
    } catch (verErr) {
        console.error('⚠️ [VERIFICACIÓN] Error inicializando módulo:', verErr.message);
    }

    // Cargar módulo independiente de Sistema Avanzado de Tickets Multi-Servidor (ticketSystem.js)
    try {
        ticketSystem.initTicketSystem(client);
    } catch (tktErr) {
        console.error('⚠️ [TICKETS AVANZADOS] Error inicializando módulo:', tktErr.message);
    }
};
