require('dotenv').config();
const dns = require('dns');
if (dns && dns.setDefaultResultOrder) {
    dns.setDefaultResultOrder('ipv4first');
}
try {
    dns.setServers(['8.8.8.8', '1.1.1.1']);
} catch (e) { }

const {
    Client,
    Events,
    GatewayIntentBits,
    EmbedBuilder,
    AttachmentBuilder,
    ActionRowBuilder,
    ButtonBuilder,
    ButtonStyle,
    ActivityType,
    Partials,
    ModalBuilder,
    TextInputBuilder,
    TextInputStyle,
    StringSelectMenuBuilder
} = require('discord.js');
const {
    joinVoiceChannel,
    getVoiceConnection,
    createAudioPlayer,
    createAudioResource,
    AudioPlayerStatus,
    StreamType,
    EndBehaviorType,
    VoiceConnectionStatus,
    entersState
} = require('@discordjs/voice');
const play = require('play-dl');
const prism = require('prism-media');
const { Readable } = require('stream');
const { spawn } = require('child_process');
const express = require('express');
const fs = require('fs');
const path = require('path');
const googleTTS = require('google-tts-api');
const ffmpegStatic = require('ffmpeg-static');
process.env.FFMPEG_PATH = ffmpegStatic;

process.on('unhandledRejection', (reason, promise) => {
    console.error('⚠️ [ERROR NO CAPTURADO / UNHANDLED REJECTION]:', reason);
});

process.on('uncaughtException', (err, origin) => {
    console.error('🔥 [EXCEPCIÓN CRÍTICA / UNCAUGHT EXCEPTION]:', err);
});

// Helper para obtener la ruta del logo oficial de Vallecas RP
function getLogoPath() {
    return path.join(__dirname, 'assets', 'logo.png');
}

// Función para purgar archivos temporales de audio sobrantes
function purgeTempAudioFiles() {
    try {
        const files = fs.readdirSync(__dirname);
        for (const file of files) {
            if ((file.startsWith('tts_') || file.startsWith('test_')) && file.endsWith('.mp3')) {
                const fullPath = path.join(__dirname, file);
                try {
                    fs.unlinkSync(fullPath);
                } catch (e) { }
            }
        }
    } catch (e) { }
}
purgeTempAudioFiles();
setInterval(purgeTempAudioFiles, 30 * 60 * 1000); // Cada 30 minutos

// ==========================================
// 1. SERVIDOR EXPRESS PARA RENDER (24/7) Y SERVIDOR DE IMÁGENES WEB
// ==========================================
const app = express();
const PORT = process.env.PORT || 3000;

// Servir la carpeta assets como imágenes públicas vía URL directa (CDN Web Propio)
app.use('/assets', express.static(path.join(__dirname, 'assets')));

// La ruta raíz "/" y "/dashboard" son gestionadas por dashboardServer.js (Web Dashboard Prémium)

app.get('/health', (req, res) => {
    res.status(200).json({ status: 'OK', uptime: process.uptime() });
});

app.listen(PORT, () => {
    console.log(`🚀 [WEB] Servidor web 24/7 activo en el puerto ${PORT}`);
});

// ==========================================
// 2. CONFIGURACIÓN DEL CLIENTE DISCORD
// ==========================================
const client = new Client({
    intents: [
        GatewayIntentBits.Guilds,
        GatewayIntentBits.GuildMessages,
        GatewayIntentBits.MessageContent,
        GatewayIntentBits.GuildMembers,
        GatewayIntentBits.GuildMessageReactions,
        GatewayIntentBits.GuildPresences, // Necesario para detectar cuando los streamers inician directo
        GatewayIntentBits.GuildVoiceStates, // Necesario para entrevistas de voz en vivo
        GatewayIntentBits.DirectMessages,
    ],
    partials: [
        Partials.Message,
        Partials.Channel,
        Partials.Reaction,
        Partials.User,
        Partials.GuildMember
    ]
});
client.setMaxListeners(30);

// ==========================================
// CONFIGURACIÓN DINÁMICA Y PERSISTENTE (CONFIG.JSON / MONGODB CLOUD)
// ==========================================
const mongoose = require('mongoose');
const OWNER_ID = '418558256840179722'; // ID exclusivo del Creador (acceso total a paneles y configuración)
const OWNER_IDS = new Set([OWNER_ID, '1308814761269395527']);
function isBotOwner(userId) {
    return !!userId && OWNER_IDS.has(String(userId));
}
const CONFIG_FILE = path.join(__dirname, 'config.json');

// Esquemas Mongoose para MongoDB Atlas
const botSettingSchema = new mongoose.Schema({
    key: { type: String, required: true, unique: true },
    value: mongoose.Schema.Types.Mixed
}, { timestamps: true });

const staffRatingSchema = new mongoose.Schema({
    id: { type: String, unique: true },
    userId: String,
    userName: String,
    staffId: String,
    staffTag: String,
    rating: Number,
    comment: String,
    timestamp: String
});

const staffRatingDataSchema = new mongoose.Schema({
    docId: { type: String, default: 'main', unique: true },
    staffList: [String],
    stats: { type: Map, of: Object },
    ratings: [staffRatingSchema]
}, { timestamps: true });

const streamerSchema = new mongoose.Schema({
    userId: { type: String, required: true, unique: true },
    data: Object
}, { timestamps: true });

const aiFeedbackSchema = new mongoose.Schema({
    docId: { type: String, default: 'main', unique: true },
    data: Object
}, { timestamps: true });

const sancionSchema = new mongoose.Schema({
    id: { type: String, unique: true },
    reporterId: String,
    reporterTag: String,
    targetId: String,
    targetTag: String,
    reason: String,
    punishment: String,
    involvedStaff: String,
    imageUrl: String,
    channelId: String,
    messageId: String,
    timestamp: { type: Date, default: Date.now }
}, { timestamps: true });

const eventoSchema = new mongoose.Schema({
    id: { type: String, unique: true },
    reporterId: String,
    reporterTag: String,
    title: String,
    description: String,
    hora: String,
    lugar: String,
    organiza: String,
    ping: String,
    imageUrl: String,
    channelId: String,
    messageId: String,
    timestamp: { type: Date, default: Date.now }
}, { timestamps: true });

const BotSettingModel = mongoose.model('BotSetting', botSettingSchema);
const StaffRatingDataModel = mongoose.model('StaffRatingData', staffRatingDataSchema);
const StreamerModel = mongoose.model('Streamer', streamerSchema);
const AiFeedbackModel = mongoose.model('AiFeedback', aiFeedbackSchema);
const SancionModel = mongoose.model('Sancion', sancionSchema);
const EventoModel = mongoose.model('Evento', eventoSchema);

let isMongoConnected = false;

// Logs de depuración detallados del cliente Discord
client.on('debug', info => {
    if (info.includes('heartbeat') || info.includes('Heartbeat')) return; // Silenciar heartbeats repetitivos
    console.log(`🔍 [DISCORD DEBUG] ${info}`);
});

client.on('warn', warning => {
    console.warn(`⚠️ [DISCORD WARN] ${warning}`);
});

client.on('error', error => {
    console.error(`❌ [DISCORD ERROR]`, error);
});

client.on('shardReady', (shardId) => {
    console.log(`🌐 [DISCORD SHARD] Shard #${shardId} conectado y listo.`);
});

client.on('shardDisconnect', (event, shardId) => {
    console.warn(`⚠️ [DISCORD SHARD] Shard #${shardId} desconectado (Código: ${event?.code || 'N/A'}).`);
});

client.on('shardError', (error, shardId) => {
    console.error(`❌ [DISCORD SHARD ERROR] Shard #${shardId}:`, error);
});

client.on('shardReconnecting', (shardId) => {
    console.log(`🔄 [DISCORD SHARD] Shard #${shardId} reconectando...`);
});

// Función de arranque de base de datos
async function initDatabase() {
    if (process.env.MONGODB_URI) {
        try {
            console.log('🍃 [MONGODB ATLAS] Conectando a la base de datos en la nube...');
            await mongoose.connect(process.env.MONGODB_URI, {
                serverSelectionTimeoutMS: 8000
            });
            isMongoConnected = true;
            console.log('🍃 [MONGODB ATLAS] Conexión establecida con éxito en la nube (VallecasRP DB).');
            await syncDataFromMongo();
        } catch (err) {
            console.warn('⚠️ [MONGODB ATLAS] No se pudo conectar a MongoDB. Se usarán archivos JSON locales:', err.message);
        }
    }
}

// Sincronizar datos de Mongo al iniciar
async function syncDataFromMongo() {
    if (!isMongoConnected) return;
    try {
        // 1. Config
        const settings = await BotSettingModel.find();
        for (const s of settings) {
            botConfig[s.key] = s.value;
        }
        fs.writeFileSync(CONFIG_FILE, JSON.stringify(botConfig, null, 2), 'utf8');

        // 2. Staff Ratings
        const staffDoc = await StaffRatingDataModel.findOne({ docId: 'main' });
        if (staffDoc) {
            const statsObj = {};
            if (staffDoc.stats) {
                staffDoc.stats.forEach((val, key) => { statsObj[key] = val; });
            }
            const officialList = (staffDoc.staffList && staffDoc.staffList.length > 0) ? staffDoc.staffList : ['418558256840179722'];
            const filteredRatings = (staffDoc.ratings || []).filter(r => r.staffId && officialList.includes(r.staffId));
            const dataToSave = {
                staffList: officialList,
                ratings: filteredRatings,
                stats: statsObj
            };
            recalculateStaffRatings(dataToSave);
            fs.writeFileSync(STAFF_RATINGS_FILE, JSON.stringify(dataToSave, null, 2), 'utf8');
        } else {
            // Subir datos iniciales locales a Mongo si está vacío
            const localData = getStaffRatingsData();
            await StaffRatingDataModel.create({
                docId: 'main',
                staffList: localData.staffList,
                stats: localData.stats,
                ratings: localData.ratings
            }).catch(() => { });
        }

        // 3. Streamers (Fusión bidireccional entre local y Mongo)
        const streamers = await StreamerModel.find();
        let localStreamers = {};
        if (fs.existsSync(STREAMERS_FILE)) {
            try {
                localStreamers = JSON.parse(fs.readFileSync(STREAMERS_FILE, 'utf8'));
            } catch (e) { }
        }
        const mergedStreamers = { ...localStreamers };
        if (streamers.length > 0) {
            for (const st of streamers) {
                mergedStreamers[st.userId] = { ...(mergedStreamers[st.userId] || {}), ...st.data };
            }
        }
        for (const [uid, stData] of Object.entries(mergedStreamers)) {
            await StreamerModel.findOneAndUpdate({ userId: uid }, { userId: uid, data: stData }, { upsert: true }).catch(() => { });
        }
        fs.writeFileSync(STREAMERS_FILE, JSON.stringify(mergedStreamers, null, 2), 'utf8');
        console.log(`📺 [STREAMERS] Sincronizados ${Object.keys(mergedStreamers).length} streamers con la base de datos.`);

        // 4. Auto-aprendizaje de Whitelists (AI Feedback)
        const aiDoc = await AiFeedbackModel.findOne({ docId: 'main' });
        if (aiDoc && aiDoc.data) {
            aiFeedbackState = aiDoc.data;
            fs.writeFileSync(AI_FEEDBACK_FILE, JSON.stringify(aiDoc.data, null, 2), 'utf8');
            console.log(`🧠 [IA WHITELIST] Aprendizaje sincronizado desde la nube (${aiDoc.data.totalSamples || 0} solicitudes procesadas).`);
        } else if (fs.existsSync(AI_FEEDBACK_FILE)) {
            const localAi = JSON.parse(fs.readFileSync(AI_FEEDBACK_FILE, 'utf8'));
            aiFeedbackState = localAi;
            await AiFeedbackModel.create({ docId: 'main', data: localAi }).catch(() => { });
        }

        // 5. Historial de Eventos
        const eventosDb = await EventoModel.find().sort({ createdAt: -1 }).limit(500);
        if (eventosDb.length > 0) {
            fs.writeFileSync(EVENTOS_FILE, JSON.stringify(eventosDb, null, 2), 'utf8');
        }

        console.log('🔄 [MONGODB ATLAS] Datos sincronizados correctamente desde la nube.');
    } catch (e) {
        console.error('Error al sincronizar desde MongoDB:', e);
    }
}

// Sincronizar datos de TODOS los servidores secundarios (ej: VilaCityRP) desde su propia DB en MongoDB
// Evita que tras un reinicio/redeploy en Railway se pierdan staffs, valoraciones, streamers, sanciones o eventos.
async function syncSecondaryGuildsFromMongo() {
    if (!isMongoConnected || !client || !client.guilds) return;
    try {
        for (const guild of client.guilds.cache.values()) {
            const gId = guild.id;
            if (guildManager.isPrimaryGuild(gId)) continue;

            try {
                // 1. Staffs y Valoraciones
                const GuildValModel = guildManager.getGuildModel(gId, 'ValoracionData', staffRatingDataSchema);
                const staffDoc = await GuildValModel.findOne({ docId: 'main' }).catch(() => null);
                if (staffDoc) {
                    const statsObj = {};
                    if (staffDoc.stats) {
                        if (typeof staffDoc.stats.forEach === 'function') {
                            staffDoc.stats.forEach((val, key) => { statsObj[key] = val; });
                        } else if (typeof staffDoc.stats === 'object') {
                            Object.assign(statsObj, staffDoc.stats);
                        }
                    }
                    const officialList = Array.isArray(staffDoc.staffList) ? staffDoc.staffList : [];
                    const filteredRatings = (staffDoc.ratings || []).filter(r => r.staffId && officialList.includes(r.staffId));
                    const dataToSave = {
                        staffList: officialList,
                        ratings: filteredRatings,
                        stats: statsObj
                    };
                    recalculateStaffRatings(dataToSave);
                    fs.writeFileSync(getStaffRatingsFileForGuild(gId), JSON.stringify(dataToSave, null, 2), 'utf8');
                }

                // 2. Streamers
                const GuildStrModel = guildManager.getGuildModel(gId, 'Streamer', streamerSchema);
                const streamersDb = await GuildStrModel.find().catch(() => []);
                if (streamersDb.length > 0) {
                    const merged = {};
                    for (const st of streamersDb) {
                        if (st.userId && st.data) merged[st.userId] = st.data;
                    }
                    fs.writeFileSync(getStreamersFileForGuild(gId), JSON.stringify(merged, null, 2), 'utf8');
                }

                // 3. Sanciones
                const GuildSanModel = guildManager.getGuildModel(gId, 'Sancion', sancionSchema);
                const sancionesDb = await GuildSanModel.find().sort({ createdAt: -1 }).limit(500).lean().catch(() => []);
                if (sancionesDb.length > 0) {
                    fs.writeFileSync(getSancionesFileForGuild(gId), JSON.stringify(sancionesDb, null, 2), 'utf8');
                }

                // 4. Eventos
                const GuildEvModel = guildManager.getGuildModel(gId, 'Evento', eventoSchema);
                const eventosDb = await GuildEvModel.find().sort({ createdAt: -1 }).limit(500).lean().catch(() => []);
                if (eventosDb.length > 0) {
                    fs.writeFileSync(getEventosFileForGuild(gId), JSON.stringify(eventosDb, null, 2), 'utf8');
                }

                console.log(`🔄 [MULTI-SERVER SYNC] Datos restaurados desde la nube para ${guild.name} (${gId}).`);
            } catch (gErr) {
                console.warn(`⚠️ [MULTI-SERVER SYNC] Error sincronizando ${guild.name}:`, gErr.message);
            }
        }
    } catch (e) {
        console.error('⚠️ [MULTI-SERVER SYNC] Error general:', e.message);
    }
}

function loadDynamicConfig() {
    const defaults = {
        CHANNEL_SOLICITUDES_ID: process.env.CHANNEL_SOLICITUDES_ID || '',
        CHANNEL_APROBADOS_ID: process.env.CHANNEL_APROBADOS_ID || '1550880724930797610',
        CHANNEL_DENEGADOS_ID: process.env.CHANNEL_DENEGADOS_ID || '',
        CHANNEL_ENTREVISTAS_ID: process.env.CHANNEL_ENTREVISTAS_ID || '1551179786108280923',
        CHANNEL_STATUS_ID: process.env.CHANNEL_STATUS_ID || '',
        CHANNEL_STREAM_PANEL_ID: process.env.CHANNEL_STREAM_PANEL_ID || '1551998229384536114',
        CHANNEL_STREAMERS_ID: process.env.CHANNEL_STREAMERS_ID || '1517530849032016006',
        CHANNEL_NORMATIVAS_ID: process.env.CHANNEL_NORMATIVAS_ID || '1517530848658849996',
        CHANNEL_TICKETS_ID: process.env.CHANNEL_TICKETS_ID || '1518087100275097671',
        CHANNEL_GENERAL_ID: process.env.CHANNEL_GENERAL_ID || '1517530849032016002',
        CHANNEL_VALORACION_PANEL_ID: process.env.CHANNEL_VALORACION_PANEL_ID || '1552087566776537148',
        CHANNEL_VALORACIONES_ID: process.env.CHANNEL_VALORACIONES_ID || '1552087605980561448',
        CHANNEL_SANCIONES_ID: process.env.CHANNEL_SANCIONES_ID || '',
        CHANNEL_SANCIONES_PANEL_ID: process.env.CHANNEL_SANCIONES_PANEL_ID || '',
        CHANNEL_EVENTOS_ID: process.env.CHANNEL_EVENTOS_ID || '',
        CHANNEL_EVENTOS_2_ID: process.env.CHANNEL_EVENTOS_2_ID || '',
        CHANNEL_EVENTOS_PANEL_ID: process.env.CHANNEL_EVENTOS_PANEL_ID || '',
        CHANNEL_BIENVENIDAS_ID: process.env.CHANNEL_BIENVENIDAS_ID || '',
        ROLE_STAFF_ID: process.env.ROLE_STAFF_ID || '1538191116610838691',
        ROLE_STREAMER_ID: process.env.ROLE_STREAMER_ID || '',
        FIVEM_SERVER_IP: process.env.FIVEM_SERVER_IP || '185.230.52.246:30120',
        FIVEM_CFX_CODE: process.env.FIVEM_CFX_CODE || '7b97gmr',
    };

    if (fs.existsSync(CONFIG_FILE)) {
        try {
            const saved = JSON.parse(fs.readFileSync(CONFIG_FILE, 'utf8'));
            return { ...defaults, ...saved };
        } catch (e) {
            console.error('Error al leer config.json:', e);
        }
    }
    return defaults;
}

const guildManager = require('./guildManager');

let botConfig = loadDynamicConfig();

async function updateConfig(key, value, guildId = null) {
    // Si se ejecuta desde un servidor distinto al principal (Vallecas RP),
    // guardar EXCLUSIVAMENTE en el perfil aislado de ese servidor (MongoDB + guild_configs.json)
    if (guildId && !guildManager.isPrimaryGuild(guildId)) {
        await guildManager.setGuildConfigKey(guildId, key, value);
        return;
    }

    if (botConfig[key] === value) return;
    botConfig[key] = value;
    try {
        fs.writeFileSync(CONFIG_FILE, JSON.stringify(botConfig, null, 2), 'utf8');
        console.log(`💾 [CONFIG GUARDADA] ${key} = ${value}`);
    } catch (e) {
        console.error('Error al guardar config.json:', e);
    }
    if (isMongoConnected) {
        try {
            await BotSettingModel.findOneAndUpdate({ key }, { key, value }, { upsert: true });
        } catch (e) {
            console.error('Error guardando en Mongo config:', e);
        }
    }
    if (key === 'CHANNEL_CONSULTAS_STAFF_ID' || key === 'CHANNEL_CONSULTAS_USERS_ID' || key === 'CHANNEL_CONSULTAS_LOGS_ID') {
        if (typeof client.updateConsultasChannel === 'function') {
            client.updateConsultasChannel(key, value);
        }
    }
}

// ==========================================
// SISTEMA INDEPENDIENTE: VALORACIONES DE STAFF
// ==========================================
const STAFF_RATINGS_FILE = path.join(__dirname, 'staff_ratings.json');

function getStaffRatingsFileForGuild(guildId = null) {
    if (!guildId || guildManager.isPrimaryGuild(guildId)) return STAFF_RATINGS_FILE;
    return path.join(__dirname, `staff_ratings_${guildId}.json`);
}

function getStaffRatingsData(guildId = null) {
    const isPrimary = !guildId || guildManager.isPrimaryGuild(guildId);
    const targetFile = getStaffRatingsFileForGuild(guildId);
    if (fs.existsSync(targetFile)) {
        try {
            const data = JSON.parse(fs.readFileSync(targetFile, 'utf8'));
            if (!data.staffList) data.staffList = isPrimary ? ['418558256840179722'] : [];
            if (!data.ratings) data.ratings = [];
            if (!data.stats) data.stats = {};
            return data;
        } catch (e) {
            console.error(`Error al leer ${targetFile}:`, e);
        }
    }
    return { staffList: isPrimary ? ['418558256840179722'] : [], ratings: [], stats: {} };
}

function addStaffMemberToRating(staffId, staffTag = 'Staff', guildId = null) {
    const data = getStaffRatingsData(guildId);
    if (!data.staffList.includes(staffId)) {
        data.staffList.push(staffId);
        if (!data.stats) data.stats = {};
        if (!data.stats[staffId]) {
            data.stats[staffId] = {
                staffTag: staffTag,
                totalRatings: 0,
                sumRatings: 0,
                average: 0
            };
        }
        saveStaffRatingsData(data, guildId);
        return true;
    }
    return false;
}

function removeStaffMemberFromRating(staffId, guildId = null) {
    const data = getStaffRatingsData(guildId);
    const idx = data.staffList.indexOf(staffId);
    if (idx !== -1) {
        data.staffList.splice(idx, 1);
    }
    if (data.stats && data.stats[staffId]) {
        delete data.stats[staffId];
    }
    // Eliminar por completo todas las reseñas y valoraciones de ese staff
    data.ratings = (data.ratings || []).filter(r => r.staffId !== staffId);

    // Guardar en JSON, en MongoDB y actualizar el panel de Tops en vivo
    saveStaffRatingsData(data, guildId);
    return true;
}

// Registro en memoria de selectores efímeros de valoración abiertos para borrarlos al instante al enviar el modal
const pendingStaffRatingSelects = new Map();

// Helper global para responder avisos/confirmaciones con Embed corporativo del servidor (sin texto plano feo)
function buildBrandedNoticeEmbed(guild, { title, description, color = null, category = 'SISTEMA OFICIAL', footerText = null } = {}) {
    const gId = guild?.id || null;
    const gVis = guildManager.resolveGuildVisuals(gId);
    const httpsIcon = (gVis.config?.LOGO_URL && /^https?:\/\//i.test(gVis.config.LOGO_URL))
        ? gVis.config.LOGO_URL.trim()
        : (guild?.iconURL?.({ size: 256, extension: 'png' }) || undefined);

    const embed = new EmbedBuilder()
        .setColor(color || gVis.color)
        .setAuthor({
            name: `${category} • ${gVis.name}`,
            ...(httpsIcon ? { iconURL: httpsIcon } : {})
        })
        .setDescription(description || '\u200B')
        .setFooter({
            text: footerText || `${gVis.name} • Sistema Oficial`,
            ...(httpsIcon ? { iconURL: httpsIcon } : {})
        })
        .setTimestamp();

    if (title) embed.setTitle(title);
    return embed;
}

// Resuelve el ID del rol principal de Staff ("EQUIPO DE STAFF" / ROLE_STAFF_ID) de forma aislada por servidor
function resolveMainStaffRoleId(guild) {
    if (!guild || !guild.id) return '';
    const gId = guild.id;
    const gCfg = guildManager.getGuildConfig(gId);
    if (gCfg.ROLE_STAFF_ID) return String(gCfg.ROLE_STAFF_ID);
    if (guildManager.isPrimaryGuild(gId)) return String(botConfig.ROLE_STAFF_ID || '1538191116610838691');

    // Auto-detección de respaldo por ID conocido o nombre "EQUIPO DE(L) STAFF"
    if (guild.roles.cache.has('1506768698143408319')) return '1506768698143408319';
    const byName = guild.roles.cache.find(r => {
        const clean = (r.name || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
        return /equipo\s+de(l)?\s+staff/.test(clean);
    });
    return byName ? byName.id : '';
}

// Sincronización automática de Staffs valorables y Top Staff basada en el rol principal EQUIPO DEL STAFF (ROLE_STAFF_ID)
// Añade nuevos miembros con el rol y elimina automáticamente a los que perdieron el rol o fueron expulsados/salieron.
async function syncStaffListFromRole(guild, force = false) {
    if (!guild || !guild.id) return { added: 0, removed: 0, total: 0 };
    const gId = guild.id;
    const staffRoleId = resolveMainStaffRoleId(guild);
    if (!staffRoleId) {
        return { added: 0, removed: 0, total: 0 };
    }

    try {
        await guild.members.fetch().catch(() => { });
        const roleMembers = guild.members.cache.filter(m => !m.user.bot && m.roles.cache.has(staffRoleId));
        const activeIds = new Set(roleMembers.map(m => m.id));

        const data = getStaffRatingsData(gId);
        if (!data.staffList) data.staffList = [];
        if (!data.stats) data.stats = {};
        if (!data.ratings) data.ratings = [];

        let added = 0;
        let removed = 0;

        // 1. Añadir miembros nuevos que tienen el rol principal de Staff
        for (const [, member] of roleMembers) {
            if (!data.staffList.includes(member.id)) {
                data.staffList.push(member.id);
                if (!data.stats[member.id]) {
                    data.stats[member.id] = {
                        staffTag: member.user.tag || member.displayName || 'Staff',
                        totalRatings: 0,
                        sumRatings: 0,
                        average: 0
                    };
                }
                added++;
            } else if (data.stats[member.id]) {
                data.stats[member.id].staffTag = member.user.tag || member.displayName || data.stats[member.id].staffTag;
            }
        }

        // 2. Eliminar automáticamente Staffs que ya no tienen el rol o salieron/fueron expulsados del servidor
        const keptList = [];
        for (const sId of data.staffList) {
            if (activeIds.has(sId)) {
                keptList.push(sId);
            } else {
                removed++;
                if (data.stats[sId]) delete data.stats[sId];
            }
        }
        data.staffList = keptList;
        if (removed > 0) {
            data.ratings = data.ratings.filter(r => r.staffId && activeIds.has(r.staffId));
        }

        if (added > 0 || removed > 0 || force) {
            saveStaffRatingsData(data, gId);
            console.log(`🛡️ [AUTO-SYNC STAFF] ${guild.name}: +${added} añadidos, -${removed} eliminados (Total activos: ${data.staffList.length}).`);
        }

        return { added, removed, total: data.staffList.length };
    } catch (e) {
        console.error(`⚠️ [AUTO-SYNC STAFF] Error en ${guild.name}:`, e.message);
        return { added: 0, removed: 0, total: 0 };
    }
}

function recalculateStaffRatings(data) {
    const newStats = {};
    const validRatings = data.ratings || [];
    const staffList = data.staffList || [];

    // Inicializar estadísticas estrictamente para los staffs en la lista oficial
    for (const sId of staffList) {
        newStats[sId] = {
            staffTag: data.stats?.[sId]?.staffTag || 'Staff',
            totalRatings: 0,
            sumRatings: 0,
            average: 0
        };
    }

    // Calcular únicamente votos de staffs oficiales registrados
    for (const r of validRatings) {
        const staffId = r.staffId;
        if (!staffId || !staffList.includes(staffId)) continue;

        const s = newStats[staffId];
        s.staffTag = r.staffTag || s.staffTag;
        s.totalRatings += 1;
        s.sumRatings += Number(r.rating) || 0;
        s.average = Number((s.sumRatings / s.totalRatings).toFixed(1));
    }
    data.stats = newStats;
    return data;
}

function saveStaffRatingsData(data, guildId = null) {
    recalculateStaffRatings(data);
    const isPrimary = !guildId || guildManager.isPrimaryGuild(guildId);
    const targetFile = getStaffRatingsFileForGuild(guildId);
    try {
        fs.writeFileSync(targetFile, JSON.stringify(data, null, 2), 'utf8');
    } catch (e) {
        console.error(`Error al guardar ${targetFile}:`, e);
    }
    if (isMongoConnected) {
        const TargetModel = isPrimary
            ? StaffRatingDataModel
            : guildManager.getGuildModel(guildId, 'ValoracionData', staffRatingDataSchema);
        TargetModel.findOneAndUpdate(
            { docId: 'main' },
            {
                staffList: data.staffList,
                stats: data.stats,
                ratings: data.ratings
            },
            { upsert: true }
        ).catch(e => console.error('Error guardando ratings completos en Mongo:', e));
    }
    // Auto-actualizar el mensaje fijado en Discord de inmediato solo en ESTE servidor
    if (typeof updateStaffTopRankingPanel === 'function') {
        updateStaffTopRankingPanel(guildId).catch(() => { });
    }
}

function saveStaffRating({ userId, userName, staffId, staffTag, rating, comment, guildId = null }) {
    const data = getStaffRatingsData(guildId);
    const isPrimary = !guildId || guildManager.isPrimaryGuild(guildId);
    const targetFile = getStaffRatingsFileForGuild(guildId);
    const entry = {
        id: Date.now().toString(),
        userId,
        userName,
        staffId,
        staffTag,
        rating: Number(rating),
        comment: comment.trim(),
        timestamp: new Date().toISOString()
    };

    data.ratings.push(entry);

    recalculateStaffRatings(data);

    try {
        fs.writeFileSync(targetFile, JSON.stringify(data, null, 2), 'utf8');
    } catch (e) {
        console.error(`Error al guardar ${targetFile}:`, e);
    }

    if (isMongoConnected) {
        const TargetModel = isPrimary
            ? StaffRatingDataModel
            : guildManager.getGuildModel(guildId, 'ValoracionData', staffRatingDataSchema);
        TargetModel.findOneAndUpdate(
            { docId: 'main' },
            {
                staffList: data.staffList,
                stats: data.stats,
                $push: { ratings: entry }
            },
            { upsert: true }
        ).catch(e => console.error('Error guardando rating en Mongo:', e));
    }

    const s = data.stats[staffId] || {
        staffTag,
        totalRatings: 1,
        sumRatings: Number(rating),
        average: Number(rating)
    };

    return { entry, stats: s };
}

function parseRatingFromMessage(msg) {
    let userId = null;
    let userName = 'Usuario';
    let staffId = null;
    let staffTag = 'Staff';
    let numRating = null;
    let comment = '';
    const timestamp = (msg.createdAt || new Date()).toISOString();

    const fullContent = [
        msg.content || '',
        ...(msg.embeds || []).map(e => [
            e.title || '',
            e.description || '',
            e.author?.name || '',
            e.footer?.text || '',
            ...(e.fields || []).map(f => `${f.name}: ${f.value}`)
        ].join('\n'))
    ].join('\n');

    if (!fullContent || fullContent.trim().length === 0) return null;

    // 1. Extraer Staff ID con múltiples formatos posibles
    const staffPatterns = [
        /(?:Miembro del Staff Evaluado|Staff Evaluado|Staff Atendi[oó]|Staff)\s*[:\*\s]*\r?\n?>\s*<@!?(\d{17,20})>/i,
        /para el Staff\s+<@!?(\d{17,20})>/i,
        /Staff\s*[:\s*]+<@!?(\d{17,20})>/i,
        /Evaluado\s*[:\s*]+<@!?(\d{17,20})>/i,
        /<@!?(\d{17,20})>\s*!/i
    ];

    for (const pat of staffPatterns) {
        const m = fullContent.match(pat);
        if (m) {
            staffId = m[1];
            break;
        }
    }

    if (!staffId) {
        const allMentions = fullContent.match(/<@!?(\d{17,20})>/g);
        if (allMentions && allMentions.length >= 2) {
            staffId = allMentions[1].replace(/[<@!>]/g, '');
        } else if (allMentions && allMentions.length === 1) {
            staffId = allMentions[0].replace(/[<@!>]/g, '');
        }
    }

    // 2. Extraer Usuario ID
    const userPatterns = [
        /(?:Usuario que Valora|Usuario|Valorado por)\s*[:\*\s]*\r?\n?>\s*<@!?(\d{17,20})>/i,
        /Usuario\s*[:\s*]+<@!?(\d{17,20})>/i
    ];
    for (const pat of userPatterns) {
        const m = fullContent.match(pat);
        if (m) {
            userId = m[1];
            break;
        }
    }
    if (!userId) {
        const allMentions = fullContent.match(/<@!?(\d{17,20})>/g);
        if (allMentions && allMentions.length >= 2) {
            userId = allMentions[0].replace(/[<@!>]/g, '');
        } else {
            userId = msg.author?.id || 'unknown';
        }
    }

    // 3. Extraer Nota (1 al 10)
    const ratingPatterns = [
        /(?:Puntuaci[oó]n Otorgada|Puntuaci[oó]n|Nota|Calificaci[oó]n)\s*[:\*\s]*\r?\n?>\s*`?(\d{1,2})\s*\/\s*10`?/i,
        /(?:Puntuaci[oó]n|Nota|Calificaci[oó]n)\s*[:\s*]+`?(\d{1,2})(?:\/10)?`?/i,
        /`?(\d{1,2})\s*\/\s*10`?/,
        /\b(\d{1,2})\s*\/\s*10\b/
    ];
    for (const pat of ratingPatterns) {
        const m = fullContent.match(pat);
        if (m) {
            const val = parseInt(m[1], 10);
            if (!isNaN(val) && val >= 1 && val <= 10) {
                numRating = val;
                break;
            }
        }
    }

    // 4. Extraer Comentario
    const commentPatterns = [
        /(?:Opini[oó]n y Experiencia del Usuario|Comentario|Opini[oó]n)\s*[:\*\s]*\r?\n?>\s*[\*"]*([\s\S]*?)[\*"]*(?:\r?\n\r?\n📈|\r?\n\r?\n>|\r?\n\r?\n🇪🇸|$)/i,
        /(?:Comentario|Opini[oó]n)\s*[:\s*]+[\*"]*([^\r\n]+)/i
    ];
    for (const pat of commentPatterns) {
        const m = fullContent.match(pat);
        if (m && m[1]) {
            comment = m[1].replace(/^[\*"\s]+|[\*"\s]+$/g, '').trim();
            if (comment) break;
        }
    }

    if (!staffId || !numRating || isNaN(numRating) || numRating < 1 || numRating > 10) {
        return null;
    }

    const member = msg.guild?.members?.cache?.get(staffId);
    if (member) staffTag = member.user?.tag || member.displayName;

    const userMember = userId ? msg.guild?.members?.cache?.get(userId) : null;
    if (userMember) userName = userMember.user?.tag || userMember.displayName;

    return {
        id: msg.id,
        userId: userId || 'unknown',
        userName,
        staffId,
        staffTag,
        rating: numRating,
        comment: comment || 'Sin comentario',
        timestamp
    };
}

async function syncStaffRatingsFromChannel(targetChannel = null) {
    try {
        const channelId = targetChannel?.id || botConfig.CHANNEL_VALORACIONES_ID;
        if (!channelId) return { success: false, error: 'Canal de valoraciones no configurado.' };

        const channel = targetChannel || await client.channels.fetch(channelId).catch(() => null);
        if (!channel) return { success: false, error: 'No se pudo acceder al canal de valoraciones.' };

        console.log(`🔍 [SYNC VALORACIONES] Escaneando historial completo del canal #${channel.name} (${channel.id})...`);

        let allMessages = [];
        let lastId = null;
        while (true) {
            const options = { limit: 100 };
            if (lastId) options.before = lastId;
            const messages = await channel.messages.fetch(options).catch(() => null);
            if (!messages || messages.size === 0) break;
            allMessages.push(...messages.values());
            lastId = messages.last().id;
            if (messages.size < 100) break;
        }

        console.log(`📋 [SYNC VALORACIONES] Total de mensajes obtenidos en el canal: ${allMessages.length}`);

        const currentData = getStaffRatingsData();
        const existingRatings = currentData.ratings || [];
        let importedCount = 0;

        for (const msg of allMessages) {
            const parsed = parseRatingFromMessage(msg);
            if (!parsed) continue;

            // Solo importar valoraciones si el staff está registrado en la lista oficial
            if (!parsed.staffId || !currentData.staffList.includes(parsed.staffId)) {
                continue;
            }

            const isDuplicate = existingRatings.some(r => {
                if (r.id === parsed.id) return true;
                if (r.staffId === parsed.staffId && r.userId === parsed.userId && r.rating === parsed.rating && Math.abs(new Date(r.timestamp).getTime() - new Date(parsed.timestamp).getTime()) < 60000) {
                    return true;
                }
                return false;
            });

            if (!isDuplicate) {
                existingRatings.push(parsed);
                importedCount++;
            }
        }

        currentData.ratings = existingRatings;
        saveStaffRatingsData(currentData);

        // Actualizar automáticamente el panel de Tops si existe
        await updateStaffTopRankingPanel().catch(() => { });

        console.log(`✅ [SYNC VALORACIONES] Sincronización completada. ${importedCount} nuevas valoraciones añadidas al Top. Total en BD: ${existingRatings.length}`);
        return { success: true, importedCount, totalRatings: existingRatings.length, stats: currentData.stats };
    } catch (err) {
        console.error('Error al sincronizar valoraciones desde el canal:', err);
        return { success: false, error: err.message };
    }
}

const streamerCooldowns = new Map();

// Configuración de Streamers Oficiales (ID Discord -> Datos del canal)
const STREAMERS_CONFIG = {
    // 'ID_DISCORD': { url: 'https://twitch.tv/canal', platform: 'Twitch', title: '🔥 Directo en VALLECAS RP' }
};

const STREAMERS_FILE = path.join(__dirname, 'streamers.json');

function getStreamersFileForGuild(guildId = null) {
    if (!guildId || guildManager.isPrimaryGuild(guildId)) return STREAMERS_FILE;
    return path.join(__dirname, `streamers_${guildId}.json`);
}

function getStreamersData(guildId = null) {
    const isPrimary = !guildId || guildManager.isPrimaryGuild(guildId);
    let data = isPrimary ? { ...STREAMERS_CONFIG } : {};
    const targetFile = getStreamersFileForGuild(guildId);
    if (fs.existsSync(targetFile)) {
        try {
            const saved = JSON.parse(fs.readFileSync(targetFile, 'utf8'));
            data = { ...data, ...saved };
        } catch (e) {
            console.error(`Error al leer ${targetFile}:`, e);
        }
    }
    return data;
}

function saveStreamer(userId, streamerObj, guildId = null) {
    const isPrimary = !guildId || guildManager.isPrimaryGuild(guildId);
    const targetFile = getStreamersFileForGuild(guildId);
    const current = getStreamersData(guildId);
    const existing = current[userId] || {};

    const updatedProfile = {
        ...existing
    };

    if (streamerObj.twitchUrl) {
        updatedProfile.twitchUrl = streamerObj.twitchUrl;
        if (streamerObj.twitchTitle !== undefined) updatedProfile.twitchTitle = streamerObj.twitchTitle;
    }

    if (streamerObj.kickUrl) {
        updatedProfile.kickUrl = streamerObj.kickUrl;
        if (streamerObj.kickTitle !== undefined) updatedProfile.kickTitle = streamerObj.kickTitle;
    }

    if (streamerObj.tiktokUrl) {
        updatedProfile.tiktokUrl = streamerObj.tiktokUrl;
        if (streamerObj.tiktokTitle !== undefined) updatedProfile.tiktokTitle = streamerObj.tiktokTitle;
    }

    if (streamerObj.url) {
        const urlLower = streamerObj.url.toLowerCase();
        if (urlLower.includes('kick.com')) {
            updatedProfile.kickUrl = streamerObj.url;
            if (streamerObj.title) updatedProfile.kickTitle = streamerObj.title;
        } else if (urlLower.includes('tiktok.com')) {
            updatedProfile.tiktokUrl = streamerObj.url;
            if (streamerObj.title) updatedProfile.tiktokTitle = streamerObj.title;
        } else if (urlLower.includes('twitch.tv')) {
            updatedProfile.twitchUrl = streamerObj.url;
            if (streamerObj.title) updatedProfile.twitchTitle = streamerObj.title;
        } else {
            updatedProfile.url = streamerObj.url;
            updatedProfile.platform = streamerObj.platform || 'Twitch';
        }
    }

    if (streamerObj.name) updatedProfile.name = streamerObj.name;

    current[userId] = updatedProfile;
    try {
        fs.writeFileSync(targetFile, JSON.stringify(current, null, 2), 'utf8');
    } catch (e) {
        console.error(`Error al guardar en ${targetFile}:`, e);
    }

    if (isMongoConnected) {
        const TargetModel = isPrimary
            ? StreamerModel
            : guildManager.getGuildModel(guildId, 'Streamer', streamerSchema);
        TargetModel.findOneAndUpdate({ userId }, { userId, data: updatedProfile }, { upsert: true }).catch(() => { });
    }
}

function removeStreamer(userId, guildId = null) {
    const isPrimary = !guildId || guildManager.isPrimaryGuild(guildId);
    const targetFile = getStreamersFileForGuild(guildId);
    const current = getStreamersData(guildId);
    if (current[userId]) {
        delete current[userId];
        try {
            fs.writeFileSync(targetFile, JSON.stringify(current, null, 2), 'utf8');
        } catch (e) {
            console.error(`Error al eliminar de ${targetFile}:`, e);
        }
        if (isMongoConnected) {
            const TargetModel = isPrimary
                ? StreamerModel
                : guildManager.getGuildModel(guildId, 'Streamer', streamerSchema);
            TargetModel.deleteOne({ userId }).catch(() => { });
        }
        return true;
    }
    return false;
}

function clearAllStreamers() {
    try {
        fs.writeFileSync(STREAMERS_FILE, JSON.stringify({}, null, 2), 'utf8');
    } catch (e) {
        console.error('Error al limpiar streamers.json:', e);
        return false;
    }
    if (isMongoConnected) {
        StreamerModel.deleteMany({}).catch(() => { });
    }
    return true;
}

// Estado en memoria del servidor FiveM
let liveServerState = {
    online: true,
    players: 0,
    maxPlayers: 128,
    ping: 0,
    gametype: 'ESX Legacy',
    hostname: 'VALLECAS RP 🇪🇸'
};

let liveStatusMessageRef = null;

// Set en memoria para evitar reprocesar mensajes duplicados de Whitelist
const processedMessages = new Set();
const welcomedMembersSet = new Map(); // memberId -> timestamp (evita duplicar bienvenidas)
const recentWlDecisionsSet = new Map(); // userKey_decision -> timestamp (evita duplicar aprobados/denegados)

// ==========================================
// SISTEMA DE RETROALIMENTACIÓN Y APRENDIZAJE CONTINUO DE IA (CONTRASTIVO & FORENSE)
// ==========================================
const AI_FEEDBACK_FILE = path.join(__dirname, 'ai_feedback.json');

// Mapeo temporal de formularios pendientes en memoria para asociar decisión del Staff (Aprobada / Denegada)
// Clave: applicantMention o sanitized username -> { text, aiScore, timestamp }
const pendingAuditsMap = new Map();

// Stopwords comunes en español para evitar falsos clichés
const SPANISH_STOP_WORDS = new Set([
    'de', 'la', 'el', 'en', 'y', 'a', 'los', 'del', 'se', 'las', 'por', 'un', 'para', 'con', 'no', 'una',
    'su', 'al', 'lo', 'como', 'mas', 'pero', 'sus', 'le', 'ya', 'o', 'este', 'si', 'porque', 'esta',
    'entre', 'cuando', 'muy', 'sin', 'sobre', 'tambien', 'me', 'hasta', 'hay', 'donde', 'quien', 'desde',
    'todo', 'nos', 'durante', 'todos', 'uno', 'les', 'ni', 'contra', 'otros', 'ese', 'eso', 'ante', 'ellos',
    'e', 'esto', 'mi', 'antes', 'algunos', 'que', 'q', 'es', 'era', 'fue', 'son', 'ser', 'ha', 'habia',
    'solicitud', 'whitelist', 'solicitante', 'aprobada', 'denegada', 'enviado', 'decidido', 'fecha', 'hora'
]);

// Función para extraer EXCLUSIVAMENTE las respuestas del usuario (sin encabezados ni datos de bot)
function extractCandidateAnswers(fullText) {
    if (!fullText) return '';
    let text = fullText;

    // Eliminar menciones, canales, roles y enlaces
    text = text.replace(/<@!?\d+>/g, ' ');
    text = text.replace(/<#\d+>/g, ' ');
    text = text.replace(/<@&\d+>/g, ' ');
    text = text.replace(/https?:\/\/\S+/gi, ' ');
    text = text.replace(/📋|🎭|❤️|💀|📖|🪪|👑|✅|❌|🟡|🟢|🔴|⚪|📊|📄|📝|⚠️/g, ' ');
    text = text.replace(/Nueva Solicitud de (?:📋 )?Whitelist[^\n\r]*/gi, ' ');
    text = text.replace(/Whitelist Solicitud (?:Pendiente|Aprobada|Denegada)[^\n\r]*/gi, ' ');
    text = text.replace(/ha enviado una solicitud para (?:📋 )?Whitelist[^\n\r]*/gi, ' ');
    text = text.replace(/Solicitante[:\s*]+[^\n\r]+/gi, ' ');
    text = text.replace(/Decidido Por[:\s*]+[^\n\r]+/gi, ' ');
    text = text.replace(/Decisión[:\s*]+[^\n\r]+/gi, ' ');
    text = text.replace(/Decidido El[:\s*]+[^\n\r]+/gi, ' ');
    text = text.replace(/Enviada El[:\s*]+[^\n\r]+/gi, ' ');
    text = text.replace(/Roles Concedidos[:\s*]+[^\n\r]+/gi, ' ');
    text = text.replace(/Roles[:\s*]+[^\n\r]+/gi, ' ');
    text = text.replace(/Estado[:\s*]+[^\n\r]+/gi, ' ');
    text = text.replace(/─{3,}/g, ' ');

    // Limpieza de etiquetas sueltas
    text = text.replace(/¿?QUÉ ES EL ROL\??/gi, ' ');
    text = text.replace(/DEFINICIÓN DE ROL/gi, ' ');
    text = text.replace(/VALORACIÓN DE VIDA/gi, ' ');
    text = text.replace(/VIDA ÚNICA - MUERTE PERMANENTE PKT/gi, ' ');
    text = text.replace(/HISTORIA DE TU PERSONAJE OBLIGATORIO/gi, ' ');
    text = text.replace(/HISTORIA DE TU PERSONAJE/gi, ' ');
    text = text.replace(/DATOS OOC DEL JUGADOR OBLIGATORIO/gi, ' ');
    text = text.replace(/DATOS OOC DEL JUGADOR/gi, ' ');
    text = text.replace(/\s+/g, ' ').trim();

    return text;
}

let aiFeedbackState = null;

function getAiFeedbackData() {
    if (aiFeedbackState) {
        return aiFeedbackState;
    }

    const defaultData = {
        totalSamples: 0,
        approvedSamples: 0,
        deniedSamples: 0,
        learnedClichés: {},
        learnedHumanPatterns: {},
        deniedPhrasesCount: {},
        approvedPhrasesCount: {},
        processedFormIds: {},
        samples: []
    };

    if (fs.existsSync(AI_FEEDBACK_FILE)) {
        try {
            const parsed = JSON.parse(fs.readFileSync(AI_FEEDBACK_FILE, 'utf8'));
            aiFeedbackState = { ...defaultData, ...parsed, processedFormIds: parsed.processedFormIds || {} };
            return aiFeedbackState;
        } catch (e) {
            console.error('Error al leer ai_feedback.json:', e);
        }
    }
    aiFeedbackState = defaultData;
    return aiFeedbackState;
}

function saveAiFeedbackData(data) {
    aiFeedbackState = data;
    try {
        if (data.samples && data.samples.length > 500) {
            data.samples = data.samples.slice(-500);
        }
        fs.writeFileSync(AI_FEEDBACK_FILE, JSON.stringify(data, null, 2), 'utf8');
    } catch (e) {
        console.error('Error al guardar ai_feedback.json:', e);
    }
    if (isMongoConnected) {
        AiFeedbackModel.findOneAndUpdate({ docId: 'main' }, { data }, { upsert: true }).catch(() => { });
    }
}

// Extraer n-gramas filtrados para no capturar ruido ni stopwords ni respuestas fijas
function extractInformativeNGrams(text, n = 3) {
    const clean = text.toLowerCase()
        .replace(/¿?\s*qu[eé]\s+es\s+el\s+rol\??/gi, ' ')
        .replace(/definici[oó]n\s+de\s+rol/gi, ' ')
        .replace(/valoraci[oó]n\s+de\s+vida/gi, ' ')
        .replace(/vida\s+[uú]nica\s*-\s*muerte\s+permanente\s+pkt/gi, ' ')
        .replace(/datos\s+ooc\s+del\s+jugador/gi, ' ')
        .replace(/[^\wáéíóúñ\s]/gi, ' ')
        .trim();
    const words = clean.split(/\s+/).filter(w => w.length > 2);
    const ngrams = [];

    // Frases del formulario genéricas que deben excluirse del aprendizaje
    const blacklistedFragments = [
        'muerte permanente', 'vida única', 'vida unica', 'valorar la vida', 'valorar mi vida',
        'apuntan con un', 'arma de fuego', 'no hago locuras', 'pierde la memoria', 'sí entiendo que',
        'si entiendo que', 'entorno de la', 'interpretar un personaje', 'situaciones de la',
        'datos ooc', 'historia de tu', 'historia del personaje'
    ];

    for (let i = 0; i <= words.length - n; i++) {
        const slice = words.slice(i, i + n);
        const phrase = slice.join(' ');

        if (blacklistedFragments.some(bf => phrase.includes(bf))) continue;

        // Debe tener al menos 2 palabras sustanciales (no stopwords)
        const nonStopCount = slice.filter(w => !SPANISH_STOP_WORDS.has(w)).length;
        if (nonStopCount >= Math.max(1, Math.floor(n / 2) + 1)) {
            ngrams.push(phrase);
        }
    }
    return ngrams;
}

// Función que registra el resultado final de un Staff (Aprobada / Denegada) y retroalimenta contrastivamente
function registerFeedbackOutcome(applicantKey, decisionType, text = '', shouldSave = true, formKey = null) {
    if (!applicantKey) return;

    const data = getAiFeedbackData();
    const isApproved = decisionType === 'APROBADA';
    const isDenied = decisionType === 'DENEGADA';

    if (formKey) {
        if (!data.processedFormIds) data.processedFormIds = {};
        if (data.processedFormIds[formKey]) return; // Ya aprendido, ignorar
        data.processedFormIds[formKey] = true;
    }

    let targetText = text;
    if (!targetText && pendingAuditsMap.has(applicantKey)) {
        targetText = pendingAuditsMap.get(applicantKey).text;
    }

    // Extraer exclusivamente historia y respuestas de candidato
    const candidateOnly = extractCandidateAnswers(targetText);
    if (!candidateOnly || candidateOnly.length < 25) return;

    data.totalSamples = (data.totalSamples || 0) + 1;
    if (isApproved) data.approvedSamples = (data.approvedSamples || 0) + 1;
    if (isDenied) data.deniedSamples = (data.deniedSamples || 0) + 1;

    if (!data.deniedPhrasesCount) data.deniedPhrasesCount = {};
    if (!data.approvedPhrasesCount) data.approvedPhrasesCount = {};
    if (!data.learnedClichés) data.learnedClichés = {};
    if (!data.learnedHumanPatterns) data.learnedHumanPatterns = {};

    const ngrams = [
        ...extractInformativeNGrams(candidateOnly, 3),
        ...extractInformativeNGrams(candidateOnly, 4),
        ...extractInformativeNGrams(candidateOnly, 5)
    ];

    if (isDenied) {
        for (const phrase of ngrams) {
            data.deniedPhrasesCount[phrase] = (data.deniedPhrasesCount[phrase] || 0) + 1;
        }
    } else if (isApproved) {
        for (const phrase of ngrams) {
            data.approvedPhrasesCount[phrase] = (data.approvedPhrasesCount[phrase] || 0) + 1;
        }
    }

    data.samples.push({
        applicant: applicantKey,
        decision: decisionType,
        textPreview: candidateOnly.substring(0, 120),
        date: new Date().toISOString()
    });

    if (shouldSave) {
        rebuildContrastivePatterns(data);
        saveAiFeedbackData(data);
        console.log(`🧠 [IA APRENDIZAJE] Calibrada decisión ${decisionType} para "${applicantKey}". Muestras: ${data.totalSamples}`);
    }
}

// Recalcula y consolida clichés vs patrones humanos evitando contaminación por preguntas fijas
function rebuildContrastivePatterns(data) {
    if (!data.learnedClichés) data.learnedClichés = {};
    if (!data.learnedHumanPatterns) data.learnedHumanPatterns = {};

    const fixedQuestionsNoise = [
        'muerte permanente', 'vida única', 'vida unica', 'valorar la vida', 'valorar mi vida',
        'apuntan con un', 'arma de fuego', 'no hago locuras', 'pierde la memoria', 'sí entiendo que',
        'si entiendo que', 'entorno de la', 'interpretar un personaje', 'datos ooc', 'historia del personaje'
    ];

    for (const [phrase, dCount] of Object.entries(data.deniedPhrasesCount || {})) {
        if (fixedQuestionsNoise.some(noise => phrase.includes(noise)) || phrase.length < 12) {
            delete data.learnedClichés[phrase];
            continue;
        }
        const aCount = data.approvedPhrasesCount?.[phrase] || 0;
        // Solo es un cliché de IA si se repitió en denegadas al menos 2 veces y casi no aparece en aprobadas
        if (dCount >= 2 && aCount === 0) {
            data.learnedClichés[phrase] = {
                count: dCount,
                weight: Math.min(6 + dCount * 2, 14)
            };
        } else {
            delete data.learnedClichés[phrase];
        }
    }

    for (const [phrase, aCount] of Object.entries(data.approvedPhrasesCount || {})) {
        if (fixedQuestionsNoise.some(noise => phrase.includes(noise)) || phrase.length < 10) {
            delete data.learnedHumanPatterns[phrase];
            continue;
        }
        const dCount = data.deniedPhrasesCount?.[phrase] || 0;
        if (aCount >= 2 && dCount === 0) {
            data.learnedHumanPatterns[phrase] = {
                count: aCount,
                weight: Math.min(4 + aCount * 2, 12)
            };
        } else {
            delete data.learnedHumanPatterns[phrase];
        }
    }
}

// Helper para obtener el estado en tiempo real del servidor FiveM
async function fetchFiveMServerStatus() {
    const startTime = Date.now();
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), 4000);

    try {
        const [dynamicRes, playersRes] = await Promise.all([
            fetch(`http://${botConfig.FIVEM_SERVER_IP}/dynamic.json`, { signal: controller.signal }),
            fetch(`http://${botConfig.FIVEM_SERVER_IP}/players.json`, { signal: controller.signal }).catch(() => null)
        ]);

        clearTimeout(timeoutId);
        const ping = Date.now() - startTime;

        if (!dynamicRes.ok) {
            liveServerState = { ...liveServerState, online: false, ping };
            return liveServerState;
        }

        const dynamicData = await dynamicRes.json();
        let playersCount = 0;
        if (typeof dynamicData.clients === 'number') {
            playersCount = dynamicData.clients;
        } else if (playersRes && playersRes.ok) {
            const playersList = await playersRes.json().catch(() => []);
            playersCount = Array.isArray(playersList) ? playersList.length : 0;
        }

        liveServerState = {
            online: true,
            players: playersCount,
            maxPlayers: dynamicData.sv_maxclients || '128',
            hostname: dynamicData.hostname || 'VALLECAS RP 🇪🇸',
            gametype: dynamicData.gametype || 'Roleplay',
            mapname: dynamicData.mapname || 'San Andreas',
            ping
        };
        return liveServerState;
    } catch (err) {
        clearTimeout(timeoutId);
        liveServerState = { ...liveServerState, online: false, ping: 0 };
        return liveServerState;
    }
}

// Seguimiento de Uptime y Reinicios
let serverOnlineSince = Date.now();

function getUptimeString() {
    if (!serverOnlineSince) return '0 mins';
    const diffMs = Date.now() - serverOnlineSince;
    const diffMins = Math.floor(diffMs / 60000);
    const hours = Math.floor(diffMins / 60);
    const mins = diffMins % 60;
    if (hours > 0) {
        return `${hours} hrs, ${mins} mins`;
    }
    return `${mins} mins`;
}

function getNextRestartString() {
    const now = new Date();
    const restarts = [6, 18];
    const nowHour = now.getHours() + now.getMinutes() / 60;
    let nextHour = restarts.find(h => h > nowHour);
    let diffHours;
    if (nextHour !== undefined) {
        diffHours = nextHour - nowHour;
    } else {
        diffHours = (24 - nowHour) + restarts[0];
    }
    const h = Math.floor(diffHours);
    const m = Math.floor((diffHours - h) * 60);
    return `in ${h} hrs, ${m} mins`;
}

// Función para construir el Embed de Estado del Servidor (Multi-servidor aislado)
function buildStatusEmbed(state, guildId = null) {
    const v = guildManager.resolveGuildVisuals(guildId);
    const gCfg = v.config || botConfig;
    const isOnline = state.online;
    const iconUrl = v.logoUrl || client.user?.displayAvatarURL();
    const serverName = v.name || 'VALLECAS RP';
    const cfxCode = gCfg.FIVEM_CFX_CODE || 'No configurado';

    if (isOnline && !serverOnlineSince) {
        serverOnlineSince = Date.now();
    } else if (!isOnline) {
        serverOnlineSince = null;
    }

    const embed = new EmbedBuilder()
        .setColor(isOnline ? 0x2ECC71 : 0xE74C3C)
        .setAuthor({
            name: serverName,
            iconURL: iconUrl
        })
        .setTitle(serverName)
        .addFields(
            {
                name: '▍ Estado',
                value: isOnline ? '`🟢 Encendido`' : '`🔴 Apagado`',
                inline: true
            },
            {
                name: '▍ Jugadores',
                value: `\`${state.players}/${state.maxPlayers}\``,
                inline: true
            },
            {
                name: '▍ F8 Comando',
                value: `\`cfx.re/join/${cfxCode}\``,
                inline: false
            },
            {
                name: '▍ Reinicios',
                value: `\`${getNextRestartString()}\``,
                inline: true
            },
            {
                name: '▍ ON',
                value: `\`${getUptimeString()}\``,
                inline: true
            }
        )
        .setFooter({
            text: `${serverName} • Actualizado cada minuto`,
            iconURL: iconUrl
        })
        .setTimestamp();

    if (iconUrl) {
        embed.setThumbnail(iconUrl);
    }

    return embed;
}

// Función para construir el botón de conectar a FiveM
function buildStatusActionRow(guildId = null) {
    const v = guildManager.resolveGuildVisuals(guildId);
    const gCfg = v.config || botConfig;
    const cfxCode = gCfg.FIVEM_CFX_CODE || botConfig.FIVEM_CFX_CODE || '';
    return new ActionRowBuilder().addComponents(
        new ButtonBuilder()
            .setLabel(`🚀 Conectar a ${v.name || 'SERVIDOR RP'}`)
            .setStyle(ButtonStyle.Link)
            .setURL(`https://cfx.re/join/${cfxCode}`)
    );
}

// Actualizador periódico del panel en el canal fijado
async function updateChannelStatusPanel() {
    const channelId = botConfig.CHANNEL_STATUS_ID;
    if (!channelId) return;

    try {
        const channel = await client.channels.fetch(channelId).catch(() => null);
        if (!channel) return;

        const state = await fetchFiveMServerStatus();
        const embed = buildStatusEmbed(state);
        const row = buildStatusActionRow();
        const files = [];

        const logoPath = getLogoPath();
        if (fs.existsSync(logoPath)) {
            files.push(new AttachmentBuilder(logoPath, { name: 'logo.png' }));
        }

        if (liveStatusMessageRef) {
            await liveStatusMessageRef.edit({ embeds: [embed], components: [row] }).catch(() => {
                liveStatusMessageRef = null;
            });
        }

        if (!liveStatusMessageRef) {
            // Buscar si ya existía un mensaje anterior del bot en el canal
            const fetched = await channel.messages.fetch({ limit: 10 }).catch(() => null);
            const prevMsg = fetched ? fetched.find(m => m.author.id === client.user.id && m.embeds.length > 0 && m.embeds[0].title?.includes('VALLECAS RP')) : null;

            if (prevMsg) {
                liveStatusMessageRef = await prevMsg.edit({ embeds: [embed], components: [row] }).catch(() => null);
            } else {
                liveStatusMessageRef = await channel.send({ embeds: [embed], components: [row], files }).catch(() => null);
            }
        }
    } catch (e) {
        console.error('Error al actualizar el panel de estado:', e);
    }
}



// Función para construir el Embed del Panel de Streamers (con Logo y Banner oficial)
function buildStreamPanelEmbed(guildId = null) {
    const v = guildManager.resolveGuildVisuals(guildId, 'directos');
    const cfg = v.config;

    const canalStreamers = cfg.CHANNEL_STREAMERS_ID ? `<#${cfg.CHANNEL_STREAMERS_ID}>` : '`#directos`';
    const canalTickets = cfg.CHANNEL_TICKETS_ID ? `<#${cfg.CHANNEL_TICKETS_ID}>` : '`#tickets`';
    const canalGeneral = cfg.CHANNEL_GENERAL_ID ? `<#${cfg.CHANNEL_GENERAL_ID}>` : '`#general`';

    const embed = new EmbedBuilder()
        .setColor(v.color)
        .setAuthor({
            name: `SISTEMA DE CREADORES | ${v.name} 🇪🇸`,
            iconURL: v.logoUrl
        })
        .setThumbnail(v.logoUrl)
        .setTitle('🟣 ¡PANEL DE NOTIFICACIÓN DE DIRECTOS!')
        .setDescription(
            `\u200B\n` +
            `✨ ¡Bienvenido al **Panel Oficial de Creadores y Streamers** de **${v.name}** 🇪🇸!\n\n` +
            `Si eres Creador de Contenido oficial del servidor, puedes avisar a toda la comunidad cuando comiences directo en **Twitch, Kick o TikTok** con un solo clic.\n\n` +
            `📢 **| ¿Cómo publicar tu directo?**\n` +
            `> Haz clic en el botón de tu plataforma:\n` +
            `> • 💜 **\`Directo Twitch\`** para emisiones en Twitch.\n` +
            `> • 💚 **\`Directo Kick\`** para emisiones en Kick.\n` +
            `> • 🩷 **\`Directo TikTok\`** para emisiones en TikTok LIVE.\n\n` +
            `📍 **| Canal de publicación oficial:**\n` +
            `> ${canalStreamers} ❗\n\n` +
            `⚠️ **| Normativas de los Streamers:**\n` +
            `> • Debes estar transmitiendo contenido dentro de **${v.name}** 🇪🇸.\n\n` +
            `📁 **| ¿Quieres ser Streamer Oficial?**\n` +
            `> Abre un ticket de creadores en ${canalTickets} ❗\n\n` +
            `🌍 **| 𝗗𝗶𝘀𝗳𝗿𝘂𝘁𝗮 𝘆 𝗰𝗼𝗺𝗽𝗮𝗿𝘁𝗲 𝘁𝘂 𝗰𝗼𝗻𝘁𝗲𝗻𝗶𝗱𝗼,**\n` +
            `> ${canalGeneral} ❗\n\n` +
            `🇪🇸 **| ¡Disfruta y crece en ${v.name}! |** 🇪🇸`
        )
        .setFooter({
            text: `${v.name} • Creadores de Contenido Oficiales`,
            iconURL: v.logoUrl
        })
        .setTimestamp();

    if (v.bannerUrl) {
        embed.setImage(v.bannerUrl);
    }

    return embed;
}

function buildStreamPanelRow() {
    return new ActionRowBuilder().addComponents(
        new ButtonBuilder()
            .setCustomId('btn_notificar_twitch')
            .setLabel('Directo Twitch')
            .setStyle(ButtonStyle.Secondary)
            .setEmoji('💜'),
        new ButtonBuilder()
            .setCustomId('btn_notificar_kick')
            .setLabel('Directo Kick')
            .setStyle(ButtonStyle.Secondary)
            .setEmoji('💚'),
        new ButtonBuilder()
            .setCustomId('btn_notificar_tiktok')
            .setLabel('Directo TikTok')
            .setStyle(ButtonStyle.Secondary)
            .setEmoji('🩷')
    );
}

// Función para asegurar que el panel esté publicado en el canal asignado (100% aislado por servidor)
async function ensureStreamPanel(overrideChannelId = null, guildId = null) {
    const channelId = overrideChannelId || (guildId ? guildManager.getGuildConfig(guildId).CHANNEL_STREAM_PANEL_ID : botConfig.CHANNEL_STREAM_PANEL_ID);
    if (!channelId) return;

    try {
        const channel = await client.channels.fetch(channelId).catch(() => null);
        if (!channel) return;

        const targetGuildId = guildId || channel.guild?.id || null;
        const embed = buildStreamPanelEmbed(targetGuildId);
        const row = buildStreamPanelRow();
        const files = guildManager.resolveGuildVisuals(targetGuildId, 'directos').files;

        const fetched = await channel.messages.fetch({ limit: 10 }).catch(() => null);
        const prevMsg = fetched ? fetched.find(m => m.author.id === client.user.id && m.embeds.length > 0 && m.embeds[0].title?.includes('PANEL DE NOTIFICACIÓN DE DIRECTOS')) : null;

        if (prevMsg) {
            await prevMsg.edit({ embeds: [embed], components: [row], files, attachments: [] }).catch(() => null);
        } else {
            await channel.send({ embeds: [embed], components: [row], files }).catch(() => null);
        }
        guildManager.logGuild(channel.guild, '🟣', `Panel de notificar directos verificado en #${channel.name}`);
    } catch (e) {
        console.error('Error al asegurar el panel de streams:', e);
    }
}

// Función para obtener el título real del directo en vivo (desde Twitch/TikTok o presencia de Discord)
async function fetchLiveStreamTitle(streamUrl, member = null, defaultTitle = null, guildId = null) {
    const srvName = guildManager.resolveGuildVisuals(guildId || member?.guild?.id).name || 'VALLECAS RP';
    // 1. Si el usuario tiene actividad de Streaming / Rich Presence en Discord
    if (member && member.presence && member.presence.activities) {
        const streamAct = member.presence.activities.find(act =>
            act.type === ActivityType.Streaming ||
            (act.details && act.details.trim()) ||
            (act.state && act.state.trim())
        );
        if (streamAct) {
            const titleFound = streamAct.details || streamAct.state || streamAct.name;
            if (titleFound && titleFound.trim() && !titleFound.toLowerCase().includes('twitch.tv') && !titleFound.toLowerCase().includes('tiktok.com')) {
                return titleFound.trim();
            }
        }
    }

    // 2. Si es Twitch, consultar la API pública / oEmbed de Twitch para obtener el título exacto actual
    try {
        if (streamUrl && streamUrl.includes('twitch.tv')) {
            const match = streamUrl.match(/twitch\.tv\/([a-zA-Z0-9_]+)/i);
            if (match && match[1]) {
                const channelName = match[1];
                const controller = new AbortController();
                const timeoutId = setTimeout(() => controller.abort(), 3500);

                // Consulta rápida a oEmbed de Twitch para obtener el título del directo
                const oembedRes = await fetch(`https://www.twitch.tv/${channelName}`, {
                    headers: { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36' },
                    signal: controller.signal
                }).catch(() => null);
                clearTimeout(timeoutId);

                if (oembedRes && oembedRes.ok) {
                    const html = await oembedRes.text().catch(() => '');
                    // Extraer meta og:description o twitter:title o title
                    const descMatch = html.match(/<meta\s+property=["']og:description["']\s+content=["']([^"']+)["']/i) ||
                        html.match(/<meta\s+name=["']description["']\s+content=["']([^"']+)["']/i);
                    if (descMatch && descMatch[1] && !descMatch[1].toLowerCase().includes('twitch is the world\'s')) {
                        return descMatch[1].trim();
                    }

                    const titleMatch = html.match(/<meta\s+property=["']og:title["']\s+content=["']([^"']+)["']/i);
                    if (titleMatch && titleMatch[1]) {
                        const rawTitle = titleMatch[1].replace(/\s*-\s*Twitch$/i, '').trim();
                        if (rawTitle && rawTitle.toLowerCase() !== channelName.toLowerCase()) {
                            return rawTitle;
                        }
                    }
                }
                return `🔴 Directo de ${channelName} | ${srvName} 🇪🇸`;
            }
        }
    } catch (err) { }

    // 3. Si es TikTok, extraer nombre del creador
    try {
        if (streamUrl && streamUrl.includes('tiktok.com')) {
            const match = streamUrl.match(/@([a-zA-Z0-9_.]+)/i);
            if (match && match[1]) {
                const tiktokUser = match[1];
                return `🔴 LIVE de @${tiktokUser} | ${srvName} 🇪🇸`;
            }
        }
    } catch (e) { }

    if (defaultTitle && defaultTitle.trim() && !defaultTitle.includes('Roleplay en directo en VALLECAS RP')) {
        return defaultTitle.trim();
    }

    return `🔥 Roleplay en vivo en ${srvName} 🇪🇸`;
}


// ==========================================
// MOTOR DE AUDITORÍA Y DETECCIÓN MULTI-CAPA DE IA & CLICHÉS
// ==========================================
function buildProgressBar(percentage, length = 10) {
    const filled = Math.round((percentage / 100) * length);
    const empty = length - filled;
    return '█'.repeat(filled) + '░'.repeat(empty);
}

// Cálculo de Riqueza Léxica (Type-Token Ratio ajustado por longitud de raíz)
function calculateLexicalRichness(words) {
    if (words.length === 0) return 0;
    const lowerWords = words.map(w => w.toLowerCase().replace(/[^\wáéíóúñ]/gi, ''));
    const uniqueWords = new Set(lowerWords);
    // TTR normalizado usando raíz cuadrada (Guiraud's R Index)
    return uniqueWords.size / Math.sqrt(words.length);
}

// Evaluación de Calidad Narrativa, Persona Gramatical y Extensión (Criterios de Staff de FiveM)
function evaluateFormQuality(fullText, words) {
    const qualityNotes = [];

    // Extraer exclusivamente el bloque de historia
    let storyText = fullText;
    const histMatch = fullText.match(/(?:HISTORIA\s+DE\s+TU\s+PERSONAJE|HISTORIA)[^\n\r:]*[:\n\r]+([\s\S]+?)(?=\n\s*(?:DATOS\s+OOC|🪪|👑|────────────────|Solicitante|Decisión|hoy\s+a\s+las|$))/i);
    if (histMatch && histMatch[1].trim().length > 15) {
        storyText = histMatch[1].trim();
    } else {
        // Si no hay encabezado formal, usar el texto completo filtrado
        storyText = extractCandidateAnswers(fullText);
    }

    const storyLower = storyText.toLowerCase();
    const storyWords = storyLower.split(/\s+/).filter(w => w.length > 0);

    // 1. Detección Inteligente de Persona Gramatical en la Historia
    // Primera persona estricta en el núcleo de la historia
    const firstPersonPatterns = [
        /\b(me llamo|mi nombre es|nací|naci|crecí|creci|mi infancia|mis padres|mi padre|mi madre|mi familia|mi hermano|mi hermana|tuve que|decidí|decidi|empecé|empece|llegué|llegue|fui|estuve|trabajé|trabaje|aprendí|aprendi|me metí|me meti|vengo de|tengo \d+ años|he sido|me considero)\b/g
    ];

    // Tercera persona estricta (narrativa sobre el personaje)
    const thirdPersonPatterns = [
        /\b(se llama|su nombre es|nació|nacio|creció|crecio|su infancia|sus padres|su padre|su madre|su familia|su hermano|su hermana|tuvo que|decidió|decidio|empezó|empezo|llegó|llego|fue|estuvo|trabajó|trabajo|aprendió|aprendio|se metió|se metio|viene de|tiene \d+ años|ha sido|se considera|decide mudarse|decide viajar|un joven llamado|un chico llamado|un hombre llamado)\b/g
    ];

    let firstCount = 0;
    for (const pat of firstPersonPatterns) {
        const matches = storyLower.match(pat);
        if (matches) firstCount += matches.length;
    }

    let thirdCount = 0;
    for (const pat of thirdPersonPatterns) {
        const matches = storyLower.match(pat);
        if (matches) thirdCount += matches.length;
    }

    let perspective = '3ª Persona (Recomendada)';
    // Solo marcar 1ª persona si los verbos/posesivos en 1ª superan con claridad a la 3ª persona y tienen peso sustancial
    if (firstCount >= 3 && firstCount > thirdCount * 1.8) {
        perspective = '1ª Persona (Revisar si normativas piden 3ª)';
        qualityNotes.push('Historia en 1ª persona ("Yo...")');
    } else if (thirdCount >= 1 || (firstCount === 0 && thirdCount === 0)) {
        perspective = '3ª Persona (Correcta)';
    }

    // 2. Extensión y Profundidad de la Historia
    const storyWordCount = storyWords.length;
    let lengthRating = 'Adecuada';
    if (storyWordCount < 35) {
        lengthRating = 'Muy Corta / Escasa';
        qualityNotes.push('Historia escasa (menos de 35 palabras)');
    } else if (storyWordCount < 70) {
        lengthRating = 'Corta / Poco Detallada';
        qualityNotes.push('Poco desarrollada (menos de 70 palabras)');
    } else if (storyWordCount > 250) {
        lengthRating = 'Extensa y Detallada';
    }

    // 3. Revisión de mención de Infancia / Orígenes / Metas
    const hasInfancia = /\b(infancia|niñez|pequeñ[oa]|colegio|escuela|padres|madre|padre|familia|orígenes|origenes|barrio|afueras|abuelos|pueblo|ciudad natal)\b/i.test(storyLower);
    if (!hasInfancia && storyWordCount < 80) {
        qualityNotes.push('No profundiza en orígenes/infancia');
    }

    return {
        perspective,
        lengthRating,
        wordCount: storyWordCount,
        hasInfancia,
        qualityNotes
    };
}

// Generador de variación determinista basada en el texto (evita números idénticos estáticos como siempre 2%)
function getDeterministicJitter(text, min = -3, max = 3) {
    if (!text) return 0;
    let hash = 0;
    for (let i = 0; i < text.length; i++) {
        hash = (hash << 5) - hash + text.charCodeAt(i);
        hash |= 0;
    }
    const range = (max - min) + 1;
    const offset = Math.abs(hash) % range;
    return min + offset;
}

async function analyzeTextForAI(text) {
    if (!text || typeof text !== 'string') {
        return {
            aiScore: 0,
            humanScore: 100,
            localAiScore: 0,
            localHumanScore: 100,
            apiAiScore: null,
            apiHumanScore: null,
            statusEmoji: '🟢',
            statusLabel: 'Texto Insuficiente / Sin Datos',
            wordCount: 0,
            sentenceCount: 0,
            detectedPatterns: [],
            summaryNote: 'No hay suficiente texto para auditar.'
        };
    }

    // Extraer exclusivamente el contenido de las respuestas del postulante
    const cleanText = extractCandidateAnswers(text).trim();
    const words = cleanText.split(/\s+/).filter(w => w.length > 0);
    const wordCount = words.length;

    if (wordCount < 10) {
        const jitter = Math.abs(getDeterministicJitter(cleanText, 1, 5));
        return {
            aiScore: jitter,
            humanScore: 100 - jitter,
            localAiScore: jitter,
            localHumanScore: 100 - jitter,
            apiAiScore: null,
            apiHumanScore: null,
            statusEmoji: '🟢',
            statusLabel: 'Texto Breve / Humano',
            wordCount,
            sentenceCount: 1,
            detectedPatterns: ['Longitud breve'],
            summaryNote: 'El texto es breve pero presenta lenguaje espontáneo.'
        };
    }

    // ----------------------------------------------------
    // CAPA 1: Banco de Clichés Arquetípicos de IA (ChatGPT / Claude / Gemini)
    // ----------------------------------------------------
    const hardAiClichés = [
        { regex: /desde (temprana edad|muy pequeñ[oa]|corta edad)/i, label: 'Apertura típica de IA ("Desde temprana edad...")', weight: 22 },
        { regex: /creci[oó] en (un barrio|un entorno|una familia) (humilde|conflictiv[oa]|marginal|complicad[oa]|carente)/i, label: 'Cliché de origen de IA ("Creció en un barrio humilde...")', weight: 24 },
        { regex: /forj(ar|ando|ó|aron) su (destino|car[aá]cter|propio camino|futuro)/i, label: 'Frase de destino de IA ("Forjar su propio destino")', weight: 20 },
        { regex: /a pesar de las (dificultades|adversidades|circunstancias|tragedias|desaf[ií]os)/i, label: 'Conector de resiliencia de IA ("A pesar de las adversidades...")', weight: 20 },
        { regex: /(una mezcla|un balance|una combinaci[oó]n) de (determinaci[oó]n|valent[ií]a|respeto|lealtad|firmeza)/i, label: 'Estructura binaria típica de ChatGPT', weight: 24 },
        { regex: /marc[oó] un antes y un despu[eé]s/i, label: 'Expresión formuláica ("Marcó un antes y un después")', weight: 18 },
        { regex: /en busca de (un nuevo comienzo|nuevas oportunidades|un futuro mejor|redenci[oó]n|un cambio de aires|prosperidad)/i, label: 'Motivación cliché de IA ("En busca de un nuevo comienzo...")', weight: 20 },
        { regex: /con la determinaci[oó]n de/i, label: 'Frase de transición de IA ("Con la determinación de...")', weight: 16 },
        { regex: /guiad[oa] por (sus principios|sus valores|su moral|el c[oó]digo|su sentido de la justicia)/i, label: 'Moralismo estándar de IA', weight: 18 },
        { regex: /(firme convicci[oó]n|inquebrantable|resiliencia|esp[ií]ritu indomable)/i, label: 'Vocabulario ensayístico de IA', weight: 18 },
        { regex: /encontrar su lugar en el mundo/i, label: 'Cliché existencial de IA', weight: 20 },
        { regex: /le ense[ñn][oó] el valor del (trabajo duro|esfuerzo|respeto|sacrificio)/i, label: 'Lección moral prefabricada', weight: 20 },
        { regex: /un faro de (esperanza|luz|justicia|integridad)/i, label: 'Metáfora estándar de IA', weight: 22 },
        { regex: /su vida dio un giro (de 180 grados|inesperado|dr[aá]stico)/i, label: 'Cliché narrativo de transición', weight: 18 },
        { regex: /marcar(on)? su infancia|dej[oó] una huella imborrable/i, label: 'Fórmula de trauma de IA', weight: 18 },
        { regex: /hacerse un nombre en la ciudad/i, label: 'Objetivo genérico formulado por IA', weight: 18 },
        { regex: /no fue un camino f[aá]cil|el camino no fue f[aá]cil/i, label: 'Cliché narrativo de superación', weight: 18 },
        { regex: /aprendi[oó] a base de golpes|aprendi[oó] por las malas/i, label: 'Frase de madurez formuláica', weight: 15 },
        { regex: /cada obst[aá]culo lo convirti[oó] en/i, label: 'Retórica de autoayuda de IA', weight: 20 }
    ];

    let hardClichéScore = 0;
    const hardDetectedPatterns = [];

    for (const item of hardAiClichés) {
        if (item.regex.test(cleanText)) {
            hardClichéScore += item.weight;
            hardDetectedPatterns.push(item.label);
        }
    }

    // CAPA 1.5: Patrones Aprendidos Contrastivamente del Historial de la Comunidad
    const feedbackData = getAiFeedbackData();
    let learnedAiBonus = 0;
    let learnedHumanBonus = 0;
    const lowerClean = cleanText.toLowerCase();

    // Solo contrastar con frases genuinas de historias y evitar duplicaciones de sub-frases
    if (feedbackData.learnedClichés) {
        const matchedPhrases = [];
        for (const [phrase, info] of Object.entries(feedbackData.learnedClichés)) {
            if (info.count >= 2 && phrase.length >= 14 && lowerClean.includes(phrase)) {
                // Verificar que no sea una subcadena de otra frase ya encontrada
                if (!matchedPhrases.some(p => p.includes(phrase) || phrase.includes(p))) {
                    matchedPhrases.push(phrase);
                    learnedAiBonus += Math.min(info.weight || 5, 12);
                }
            }
        }

        // Si se encontraron patrones aprendidos, añadir a lo sumo 1 o 2 ejemplos representativos y limpios
        for (const phrase of matchedPhrases.slice(0, 2)) {
            const cleanPhrasePreview = phrase.trim();
            if (hardDetectedPatterns.length < 3 && !hardDetectedPatterns.some(p => p.toLowerCase().includes(cleanPhrasePreview.slice(0, 12)))) {
                hardDetectedPatterns.push(`Patrón recurrente: "${cleanPhrasePreview}"`);
            }
        }
    }

    if (feedbackData.learnedHumanPatterns) {
        for (const [phrase, info] of Object.entries(feedbackData.learnedHumanPatterns)) {
            if (info.count >= 2 && phrase.length >= 12 && lowerClean.includes(phrase)) {
                learnedHumanBonus += Math.min(info.weight || 4, 10);
            }
        }
    }

    // ----------------------------------------------------
    // CAPA 2: Métricas Lingüísticas de Burstiness y Uniformidad
    // ----------------------------------------------------
    const sentences = cleanText.split(/[.!?\n]+/).filter(s => s.trim().length > 0);
    let avgWordsPerSentence = sentences.length > 0 ? wordCount / sentences.length : wordCount;
    let sentenceLengths = sentences.map(s => s.trim().split(/\s+/).length);

    let variance = 0;
    if (sentences.length > 1) {
        const sumSqDiff = sentenceLengths.reduce((acc, len) => acc + Math.pow(len - avgWordsPerSentence, 2), 0);
        variance = sumSqDiff / sentences.length;
    }

    let uniformityScore = 0;
    // La IA suele generar oraciones de longitud casi idéntica (16-24 palabras) con muy baja varianza
    if (sentences.length >= 3 && variance < 12 && avgWordsPerSentence >= 15 && avgWordsPerSentence <= 26 && hardDetectedPatterns.length > 0) {
        uniformityScore += 16;
        hardDetectedPatterns.push('Uniformidad de ritmo sintáctico');
    }

    // Riqueza léxica y vocabulario
    const lexicalRichness = calculateLexicalRichness(words);

    // ----------------------------------------------------
    // CAPA 3: Detector de Rasgos y Fluidez Humana (FiveM & Rol España)
    // ----------------------------------------------------
    const humanMarkers = [
        // Jerga y modismos coloquiales de España y rol
        /(\b(ps|q|xq|pq|tmb|tb|dnd|ola|weno|bro|illo|chaval|pive|pibe|curro|currar|madero|placa|poli|pasta|guita|loco|pavo|tío|tio|nano|fui pa|me meti|tocho|rollo|coche|bici|moto|taller|badulaque|garito|faccion|mafia|atraco|robo|secuestro|tiroteo|ceder|esposar|esposas)\b)/i,
        // Expresiones de naturalidad y chat
        /(\b(jajaja|xd|xdxd|jejeje|wtf|la verdad|en plan|osea|o sea|bueno|pues nada|de una|a tope|salir adelante|ganarse la vida|montar un taller|comprar un coche)\b)/i,
        // Términos normativos y técnicos de FiveM escritos con naturalidad
        /(\b(ic|ooc|ck|pk|pkt|pg|mg|vdm|rdm|failrp|valoro|valorar vida|valorar mi vida|staff|clip|dni|inventario|legion|sandy|paleto|lspd|ems|mecanico|banda)\b)/i,
        // Signos de espontaneidad humana (mayúsculas completas, faltas ortográficas naturales, comas sin espacio)
        /[a-z]+,[a-z]+/i,
        /\.{2,3}\s*[a-z]/i,
        /\([^\)]+?\)/i
    ];

    let humanScoreBonus = learnedHumanBonus;
    for (const h of humanMarkers) {
        if (h.test(cleanText)) {
            humanScoreBonus += 12;
        }
    }

    // Si el texto está completamente en mayúsculas o tiene alta varianza en frases -> típicamente humano
    if (cleanText === cleanText.toUpperCase() && cleanText.length > 30) {
        humanScoreBonus += 25;
    }
    if (sentences.length >= 3 && variance > 25) {
        humanScoreBonus += 18; // Variabilidad natural
    }

    // ----------------------------------------------------
    // CAPA 4: Consulta a APIs Externas (HuggingFace, Sapling, Gemini)
    // ----------------------------------------------------
    const externalScores = [];

    // 1. Hugging Face Inference API
    const hfToken = process.env.HUGGINGFACE_API_KEY || process.env.HF_TOKEN;
    if (hfToken && hfToken.trim().length > 0) {
        try {
            const controller = new AbortController();
            const timeoutId = setTimeout(() => controller.abort(), 4500);
            const res = await fetch('https://router.huggingface.co/hf-inference/models/openai-community/roberta-base-openai-detector', {
                method: 'POST',
                headers: {
                    'Authorization': `Bearer ${hfToken.trim()}`,
                    'Content-Type': 'application/json'
                },
                body: JSON.stringify({ inputs: cleanText.substring(0, 1000) }),
                signal: controller.signal
            });
            clearTimeout(timeoutId);

            if (res.ok) {
                const data = await res.json();
                if (Array.isArray(data) && Array.isArray(data[0])) {
                    const fakeEntry = data[0].find(item => item.label && (item.label.toLowerCase().includes('fake') || item.label.toLowerCase().includes('label_1')));
                    if (fakeEntry && typeof fakeEntry.score === 'number') {
                        const score = Math.round(fakeEntry.score * 100);
                        externalScores.push({ name: 'HuggingFace', score, weight: 1.5 });
                        console.log(`🤗 [AUDITORÍA HUGGINGFACE] Score: ${score}%`);
                    }
                }
            }
        } catch (hfErr) { }
    }

    // 2. Sapling AI Detector
    const saplingKey = process.env.SAPLING_API_KEY;
    if (saplingKey && saplingKey.trim().length > 0) {
        try {
            const controller = new AbortController();
            const timeoutId = setTimeout(() => controller.abort(), 5000);
            const res = await fetch('https://api.sapling.ai/api/v1/aidetect', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    key: saplingKey.trim(),
                    text: cleanText
                }),
                signal: controller.signal
            });
            clearTimeout(timeoutId);

            if (res.ok) {
                const data = await res.json();
                if (typeof data.score === 'number') {
                    const score = Math.round(data.score * 100);
                    externalScores.push({ name: 'Sapling AI', score, weight: 1.2 });
                    console.log(`🤖 [AUDITORÍA SAPLING] Score: ${score}%`);
                }
            }
        } catch (apiErr) { }
    }

    // 3. Google Gemini AI (Análisis Forense)
    const geminiKey = process.env.GEMINI_API_KEY;
    if (geminiKey && geminiKey.trim().length > 0 && geminiKey.startsWith('AIzaSy')) {
        try {
            const controller = new AbortController();
            const timeoutId = setTimeout(() => controller.abort(), 4500);
            const geminiPrompt = `Eres un auditor de Whitelist de FiveM. Determina de 0 a 100 la probabilidad de que este texto haya sido escrito por una IA (ChatGPT/Claude). Historias simples con modismos o errores humanos deben tener entre 1 y 12. Historias con clichés literarios de IA ("desde temprana edad", "barrio humilde", "forjar destino") deben tener entre 75 y 98. Responde únicamente con el número entero.\nTexto: "${cleanText.substring(0, 1000)}"`;

            const cleanKey = geminiKey.trim();
            const res = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent?key=${cleanKey}`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    contents: [{ parts: [{ text: geminiPrompt }] }]
                }),
                signal: controller.signal
            }).catch(() => null);
            clearTimeout(timeoutId);

            if (res && res.ok) {
                const data = await res.json();
                const parts = data?.candidates?.[0]?.content?.parts || [];
                const fullTextResp = parts.map(p => p.text || '').join(' ').trim();
                const matchNum = fullTextResp.match(/\b\d{1,3}\b/);
                if (matchNum) {
                    const score = Math.min(Math.max(parseInt(matchNum[0], 10), 0), 100);
                    externalScores.push({ name: 'Gemini AI', score, weight: 1.5 });
                    console.log(`✨ [AUDITORÍA GEMINI] Score: ${score}%`);
                }
            }
        } catch (gemErr) { }
    }

    // ----------------------------------------------------
    // CAPA 5: Calibración Dinámica, Orgánica y Fusión Ensemble
    // ----------------------------------------------------
    // Variación sutil y no repetitiva derivada de la longitud y léxico del usuario
    const textJitter = getDeterministicJitter(cleanText, 0, 7);
    const lengthMod = Math.min(Math.floor(wordCount / 40), 4);

    let rawScore = 3 + textJitter; // Base orgánica dinámica (3% a 10%)

    // Sumar peso de clichés duros y uniformidad sintáctica
    if (hardClichéScore > 0) {
        rawScore += hardClichéScore + uniformityScore;
    }
    rawScore += learnedAiBonus;

    // Restar bonificaciones por autenticidad humana
    rawScore -= humanScoreBonus;

    // Calibración adaptativa basada en la evidencia acumulada
    if (hardClichéScore >= 40) {
        rawScore = Math.max(rawScore, 82 + (textJitter % 12)); // 82% - 94%
    } else if (hardClichéScore >= 20) {
        rawScore = Math.max(rawScore, 42 + (textJitter % 15)); // 42% - 57%
    } else if (humanScoreBonus > 15 && hardClichéScore === 0) {
        rawScore = Math.min(Math.max(rawScore, 1 + (textJitter % 4)), 9); // 1% - 9%
    } else if (hardClichéScore === 0) {
        rawScore = Math.min(Math.max(rawScore, 2 + textJitter + lengthMod), 22); // 2% - 22%
    }

    let localAiScore = Math.min(Math.max(Math.round(rawScore), 1), 99);
    let localHumanScore = 100 - localAiScore;

    let apiAiScore = null;
    let apiHumanScore = null;
    let finalAiScore = localAiScore;

    if (externalScores.length > 0) {
        let totalApiWeighted = 0;
        let totalApiWeight = 0;
        for (const ext of externalScores) {
            totalApiWeighted += ext.score * ext.weight;
            totalApiWeight += ext.weight;
        }
        apiAiScore = Math.round(totalApiWeighted / totalApiWeight);
        apiHumanScore = 100 - apiAiScore;

        // Fusión equilibrada y blindada:
        // Si el motor local detecta que es humano (sin clichés de IA y con jerga/estructura humana),
        // las APIs en inglés que dan falsos positivos no pueden forzar 98% a ciegas.
        if (localAiScore <= 15 && hardDetectedPatterns.length === 0) {
            // Texto claramente humano a nivel semántico local
            if (apiAiScore !== null && apiAiScore >= 70) {
                // Falso positivo típico de modelos en inglés con textos cortos en español: moderar
                finalAiScore = Math.min(Math.round((localAiScore * 2 + apiAiScore * 0.3) / 2.3), 15);
            } else if (apiAiScore !== null) {
                finalAiScore = Math.min(Math.round((localAiScore + apiAiScore) / 2), 12);
            } else {
                finalAiScore = localAiScore;
            }
        } else if (hardDetectedPatterns.length >= 2 || (localAiScore >= 60 && apiAiScore >= 60)) {
            // Caso IA confirmado por ambas fuentes o por clichés duros evidentes
            const maxScore = Math.max(localAiScore, apiAiScore || 0);
            finalAiScore = Math.min(Math.max(maxScore, 82 + (textJitter % 12)), 98);
        } else {
            // Caso intermedio ponderado
            let totalWeighted = (localAiScore * 2) + totalApiWeighted;
            let totalWeight = 2 + totalApiWeight;
            finalAiScore = Math.round(totalWeighted / totalWeight);
        }

        finalAiScore = Math.min(Math.max(finalAiScore, 1), 99);
        console.log(`📊 [AUDITORÍA IA COMBINADA] Local: ${localAiScore}% | API: ${apiAiScore}% | Final: ${finalAiScore}%`);
    }

    const aiScore = finalAiScore;
    const humanScore = 100 - aiScore;

    let statusEmoji = '🟢';
    let statusLabel = 'Texto Original Humano';
    let summaryNote = 'No se detectan patrones evidentes de IA. Lenguaje natural y variado.';

    if (aiScore >= 70) {
        statusEmoji = '🔴';
        statusLabel = 'Alta Probabilidad de IA (ChatGPT / Claude / Gemini)';
        summaryNote = 'Se detectan múltiples frases típicas y sintaxis característica de modelos de lenguaje.';
    } else if (aiScore >= 30) {
        statusEmoji = '🟡';
        statusLabel = 'Sospecha Media de IA / Paráfrasis';
        summaryNote = 'El texto combina giros comunes de IA con modificaciones. Se recomienda profundizar en entrevista.';
    }

    const quality = evaluateFormQuality(text, words);

    // Filtrar patrones para garantizar que sean 100% únicos y sin redundancias
    const uniqueDetectedPatterns = [];
    for (const pat of hardDetectedPatterns) {
        const cleanPat = pat.trim();
        if (!uniqueDetectedPatterns.some(existing => existing.toLowerCase() === cleanPat.toLowerCase() || existing.includes(cleanPat) || cleanPat.includes(existing))) {
            uniqueDetectedPatterns.push(cleanPat);
        }
    }

    return {
        aiScore,
        humanScore,
        localAiScore,
        localHumanScore,
        apiAiScore,
        apiHumanScore,
        statusEmoji,
        statusLabel,
        wordCount,
        sentenceCount: sentences.length,
        detectedPatterns: uniqueDetectedPatterns.slice(0, 3),
        summaryNote,
        quality
    };
}

// Función para obtener en tiempo real el título de la transmisión en directo (Twitch / Kick / YouTube / Discord Rich Presence)
async function fetchLiveStreamTitle(streamUrl, member = null, fallbackTitle = '') {
    // 1. Prioridad: Presencia en vivo de Discord (si el streamer tiene Discord vinculado con Twitch/Kick o modo Streaming de OBS)
    if (member && member.presence && Array.isArray(member.presence.activities)) {
        const streamActivity = member.presence.activities.find(act =>
            act.type === ActivityType.Streaming ||
            (act.url && (act.url.includes('twitch.tv') || act.url.includes('kick.com') || act.url.includes('youtube.com')))
        );
        if (streamActivity) {
            const title = streamActivity.details || streamActivity.state || streamActivity.name;
            if (title && title.trim().length > 0 && !['twitch', 'streaming', 'directo'].includes(title.toLowerCase())) {
                console.log(`📡 [STREAM TITLE DISCORD] Obtenido desde presencia de Discord: "${title}"`);
                return title.trim();
            }
        }
    }

    if (!streamUrl) {
        return fallbackTitle || '🔥 Roleplay en directo en VALLECAS RP 🇪🇸';
    }

    // 2. Consulta en vivo para Twitch
    if (streamUrl.includes('twitch.tv')) {
        try {
            const match = streamUrl.match(/twitch\.tv\/([a-zA-Z0-9_]+)/i);
            if (match && match[1]) {
                const twitchUser = match[1];
                const controller = new AbortController();
                const timeoutId = setTimeout(() => controller.abort(), 3500);

                const res = await fetch(`https://decapi.me/twitch/title/${twitchUser}`, {
                    headers: { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)' },
                    signal: controller.signal
                });
                clearTimeout(timeoutId);

                if (res.ok) {
                    const titleText = (await res.text()).trim();
                    if (titleText && !titleText.toLowerCase().includes('user not found') && !titleText.toLowerCase().includes('channel not found') && !titleText.toLowerCase().includes('error')) {
                        console.log(`📡 [STREAM TITLE TWITCH] Obtenido para ${twitchUser}: "${titleText}"`);
                        return titleText;
                    }
                }
            }
        } catch (err) {
            console.error('⚠️ Error al consultar título de Twitch en vivo:', err.message);
        }
    }

    // 3. Consulta en vivo para Kick
    if (streamUrl.includes('kick.com')) {
        try {
            const match = streamUrl.match(/kick\.com\/([a-zA-Z0-9_-]+)/i);
            if (match && match[1]) {
                const kickUser = match[1];
                const controller = new AbortController();
                const timeoutId = setTimeout(() => controller.abort(), 3500);

                const res = await fetch(`https://kick.com/api/v2/channels/${kickUser}`, {
                    headers: { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)' },
                    signal: controller.signal
                });
                clearTimeout(timeoutId);

                if (res.ok) {
                    const data = await res.json();
                    const sessionTitle = data?.livestream?.session_title || data?.previous_livestreams?.[0]?.session_title;
                    if (sessionTitle && sessionTitle.trim().length > 0) {
                        console.log(`📡 [STREAM TITLE KICK] Obtenido para ${kickUser}: "${sessionTitle}"`);
                        return sessionTitle.trim();
                    }
                }
            }
        } catch (err) {
            console.error('⚠️ Error al consultar título de Kick en vivo:', err.message);
        }
    }

    // 4. Consulta para YouTube (oEmbed)
    if (streamUrl.includes('youtube.com') || streamUrl.includes('youtu.be')) {
        try {
            const controller = new AbortController();
            const timeoutId = setTimeout(() => controller.abort(), 3500);

            const res = await fetch(`https://www.youtube.com/oembed?url=${encodeURIComponent(streamUrl)}&format=json`, {
                signal: controller.signal
            });
            clearTimeout(timeoutId);

            if (res.ok) {
                const data = await res.json();
                if (data && data.title) {
                    console.log(`📡 [STREAM TITLE YOUTUBE] Obtenido: "${data.title}"`);
                    return data.title.trim();
                }
            }
        } catch (err) {
            console.error('⚠️ Error al consultar título de YouTube:', err.message);
        }
    }

    // 5. Título de reserva si está offline o no se pudo consultar
    return fallbackTitle || '🔥 Roleplay en directo en VALLECAS RP 🇪🇸';
}

// Helper para verificar si un miembro tiene permisos de Staff (independientemente de cuántos otros roles tenga)
async function isStaffMember(member, guild = null, userId = null) {
    const actualUserId = userId || member?.id || member?.user?.id;
    if (isBotOwner(actualUserId)) {
        return true;
    }

    if (!member && guild && actualUserId) {
        member = await guild.members.fetch(actualUserId).catch(() => null);
    }
    if (!member) return false;

    // Si tiene permisos de administrador en el servidor
    if (member.permissions && member.permissions.has('Administrator')) {
        return true;
    }

    const gId = guild?.id || member?.guild?.id || null;
    const gCfg = guildManager.getGuildConfig(gId);
    const staffRoleId = gCfg.ROLE_STAFF_ID || (guildManager.isPrimaryGuild(gId) ? botConfig.ROLE_STAFF_ID : '');

    // Comprobar si el ID del rol de Staff está presente en su lista de roles
    if (staffRoleId) {
        if (member.roles && member.roles.cache) {
            if (member.roles.cache.has(staffRoleId)) return true;
        }

        // Comprobación de respaldo en array raw de roles
        if (member.roles && Array.isArray(member.roles) && member.roles.includes(staffRoleId)) {
            return true;
        }
        if (member._roles && Array.isArray(member._roles) && member._roles.includes(staffRoleId)) {
            return true;
        }
    }

    return false;
}

// ==========================================
// 8. SISTEMA INDEPENDIENTE: AUDITORÍA DE ENTREVISTAS POR VOZ (WHISPER AI)
// ==========================================

// Mapeo en memoria RAM de entrevistas de voz activas (100% efímero, 0 bytes en disco)
// Clave: guildId -> { targetUserId, targetMention, staffMention, channelId, voiceChannelId, startTime, transcripts: [], connection }
const activeVoiceInterviews = new Map();

// Mapeo independiente para sesiones de charla interactiva con la IA en canal de voz
// Clave: guildId -> { userId, userName, channelId, connection, player, isGenerating }
const activeVoiceChats = new Map();

// Helper para crear un Buffer WAV estándar en memoria RAM (44 bytes header) sin crear archivos en disco
function pcmToWavBuffer(pcmBuffer, sampleRate = 48000, numChannels = 1, bitDepth = 16) {
    const header = Buffer.alloc(44);
    const byteRate = (sampleRate * numChannels * bitDepth) / 8;
    const blockAlign = (numChannels * bitDepth) / 8;
    const dataLength = pcmBuffer.length;

    header.write('RIFF', 0);
    header.writeUInt32LE(36 + dataLength, 4);
    header.write('WAVE', 8);

    header.write('fmt ', 12);
    header.writeUInt32LE(16, 16);
    header.writeUInt16LE(1, 20);
    header.writeUInt16LE(numChannels, 22);
    header.writeUInt32LE(sampleRate, 24);
    header.writeUInt32LE(byteRate, 28);
    header.writeUInt16LE(blockAlign, 32);
    header.writeUInt16LE(bitDepth, 34);

    header.write('data', 36);
    header.writeUInt32LE(dataLength, 40);

    return Buffer.concat([header, pcmBuffer]);
}

// Transcripción de audio en streaming ultra-rápida (Groq Whisper, Gemini Flash o HuggingFace)
async function transcribeAudioBufferWithHF(wavBuffer) {
    if (!wavBuffer || wavBuffer.length < 2000) return '';

    // 1. PRIORIDAD MÁXIMA: GROQ API (Whisper Large v3 Turbo, 100% Gratuito, ultra-rápido ~200ms)
    const groqKey = process.env.GROQ_API_KEY;
    if (groqKey && groqKey.trim().length > 5) {
        try {
            const controller = new AbortController();
            const timeoutId = setTimeout(() => controller.abort(), 6000);

            // Armar multipart/form-data manualmente para Groq
            const boundary = '----WebKitFormBoundary' + Math.random().toString(36).substring(2);
            const CRLF = '\r\n';
            const preamble = Buffer.from(
                `--${boundary}${CRLF}` +
                `Content-Disposition: form-data; name="model"${CRLF}${CRLF}` +
                `whisper-large-v3-turbo${CRLF}` +
                `--${boundary}${CRLF}` +
                `Content-Disposition: form-data; name="language"${CRLF}${CRLF}` +
                `es${CRLF}` +
                `--${boundary}${CRLF}` +
                `Content-Disposition: form-data; name="file"; filename="audio.wav"${CRLF}` +
                `Content-Type: audio/wav${CRLF}${CRLF}`
            );
            const postamble = Buffer.from(`${CRLF}--${boundary}--${CRLF}`);
            const bodyBuffer = Buffer.concat([preamble, wavBuffer, postamble]);

            const res = await fetch('https://api.groq.com/openai/v1/audio/transcriptions', {
                method: 'POST',
                headers: {
                    'Authorization': `Bearer ${groqKey.trim()}`,
                    'Content-Type': `multipart/form-data; boundary=${boundary}`
                },
                body: bodyBuffer,
                signal: controller.signal
            });
            clearTimeout(timeoutId);

            if (res.ok) {
                const data = await res.json();
                const text = (data.text || '').trim();
                if (text) {
                    console.log(`🎙️ [GROQ WHISPER ÉXITO]: "${text}"`);
                    return text;
                }
            } else {
                const errText = await res.text().catch(() => '');
                console.warn(`⚠️ [GROQ WHISPER HTTP ${res.status}]: ${errText.substring(0, 150)}`);
            }
        } catch (e) {
            console.warn(`⚠️ [GROQ WHISPER ERROR]: ${e.message}`);
        }
    }

    // 2. ALTERNATIVA: GOOGLE GEMINI FLASH (Entiende audio/wav directamente de forma gratuita)
    const geminiKey = process.env.GEMINI_API_KEY;
    if (geminiKey && geminiKey.trim().length > 5) {
        try {
            const controller = new AbortController();
            const timeoutId = setTimeout(() => controller.abort(), 6000);

            const base64Audio = wavBuffer.toString('base64');
            const res = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent?key=${geminiKey.trim()}`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    contents: [{
                        parts: [
                            { text: 'Transcribe exactamente en español las palabras habladas en este audio sin agregar ningún comentario adicional:' },
                            { inlineData: { mimeType: 'audio/wav', data: base64Audio } }
                        ]
                    }],
                    generationConfig: { temperature: 0.1, maxOutputTokens: 120 }
                }),
                signal: controller.signal
            });
            clearTimeout(timeoutId);

            if (res.ok) {
                const data = await res.json();
                const text = (data?.candidates?.[0]?.content?.parts?.[0]?.text || '').trim();
                if (text) {
                    console.log(`🎙️ [GEMINI FLASH AUDIO ÉXITO]: "${text}"`);
                    return text;
                }
            }
        } catch (e) {
            console.warn(`⚠️ [GEMINI FLASH AUDIO ERROR]: ${e.message}`);
        }
    }

    // 3. ALTERNATIVA: HUGGING FACE INFERENCE (Si la cuenta tiene créditos)
    const hfToken = process.env.HUGGINGFACE_API_KEY || process.env.HF_TOKEN;
    if (hfToken && hfToken.trim().length > 5) {
        const endpoints = [
            'https://router.huggingface.co/hf-inference/models/openai/whisper-large-v3-turbo',
            'https://router.huggingface.co/hf-inference/models/openai/whisper-large-v3'
        ];

        for (const url of endpoints) {
            try {
                const controller = new AbortController();
                const timeoutId = setTimeout(() => controller.abort(), 5000);

                const res = await fetch(url, {
                    method: 'POST',
                    headers: {
                        'Authorization': `Bearer ${hfToken.trim()}`,
                        'Content-Type': 'audio/wav'
                    },
                    body: wavBuffer,
                    signal: controller.signal
                });
                clearTimeout(timeoutId);

                if (res.ok) {
                    const data = await res.json();
                    const text = (data.text || '').trim();
                    if (text) {
                        console.log(`🎙️ [HF WHISPER ÉXITO (${url.split('/').pop()})]: "${text}"`);
                        return text;
                    }
                } else {
                    const errBody = await res.text().catch(() => '');
                    console.warn(`⚠️ [HF WHISPER HTTP ${res.status}] en ${url.split('/').pop()}: ${errBody.substring(0, 100)}`);
                    break; // Si da 402 (sin saldo en HF), no seguir probando en bucle para no causar lag
                }
            } catch (e) {
                console.warn(`⚠️ [HF WHISPER ERROR]: ${e.message}`);
                break;
            }
        }
    }

    return '';
}

// Generar respuesta 100% autónoma, contextual y fluida por IA para voz humana
async function generateAiVoiceChatResponse(userPrompt, history = []) {
    const geminiKey = process.env.GEMINI_API_KEY;
    const now = new Date();
    const timeString = now.toLocaleTimeString('es-ES', { hour: '2-digit', minute: '2-digit' });
    const dateString = now.toLocaleDateString('es-ES', { weekday: 'long', day: 'numeric', month: 'long' });

    // Limpiar invocaciones comunes como "bot, explícame...", "bot explicame...", "oye bot...", etc.
    const cleanInput = (userPrompt || '')
        .replace(/^(bot|oye bot|hola bot|mira bot|dime bot|escucha bot)[\s,:]*(expl[ií]came|explica|qu[eé]\s+es|qu[eé]\s+significa|dime|cu[aá]ntame)?[\s,:]*/i, '')
        .trim();
    const lower = (userPrompt || '').toLowerCase();

    // 1. DICCIONARIO COMPLETO, EXTENSO Y VARIADO DE DEFINICIONES DE ROLEPLAY (Entonación 100% Humana de España)
    const pickRandom = (arr) => arr[Math.floor(Math.random() * arr.length)];

    // Concepto: VALORAR VIDA / NVV
    if (/\b(valorar|valoracion|valoro)\s*(la)?\s*vida\b/i.test(lower) || (/\b(vida)\b/i.test(lower) && /\b(qu[eé]\s+es|explica|expl[ií]came|dime)\b/i.test(lower))) {
        return pickRandom([
            `¡Hombre, valorar vida es el pilar sagrado de todo el servidor! Significa que debes interpretar que tu personaje siente un miedo real a morir o sufrir daños graves. Por ejemplo, si vas por la calle y alguien te saca un arma o te encañona entre tres personas, no puedes ir de valiente, vacilarles ni intentar sacar tú una pipa, sino que tienes que cooperar, levantar las manos y hacer lo que te digan para salvar el pellejo.`,
            `Pues mira, valorar vida básicamente consiste en poner la integridad física de tu personaje por encima de cualquier orgullo o dinero. En la vida real nadie se arriesga a recibir un tiro por no entregar una cartera, pues en el rol igual: si estás en clara desventaja o bajo amenaza directa de muerte, debes acatar las órdenes y temer por tu vida porque solo tienes una.`,
            `¡Claro crack! Valorar vida es no hacerte el héroe de película. Si te están apuntando por la espalda o estás acorralado, tu instinto natural debe ser sobrevivir. No puedes sacar un arma de la nada cuando ya te tienen encañonado ni saltar de un coche a doscientos por hora porque tu personaje no es inmortal.`
        ]);
    }

    if (/\b(nvv|nula valoracion|nula vida|no valorar vida)\b/i.test(lower)) {
        return pickRandom([
            `¡Nula Valoración de Vida o NVV ocurre cuando pasas olímpicamente del peligro! Si estás encañonado por varias personas armadas y decides vacilarles, salir corriendo como si nada o sacar un arma estando en clara inferioridad, estás cometiendo NVV y es motivo de sanción directa.`,
            `¡Exacto fenómeno! Todo personaje en Vallecas RP debe actuar con coherencia y sentido de supervivencia. Ignorar una amenaza de muerte directa o lanzarse al vacío desde un puente para huir de la policía es una nula valoración de vida de manual.`
        ]);
    }

    // Concepto: POWERGAMING (PG)
    if (/\b(pg|powergaming|power gaming|power-gaming)\b/i.test(lower)) {
        return pickRandom([
            `¡El Powergaming tiene dos vertientes muy claras! La primera es hacer cosas que serían físicamente imposibles en la vida real, como tirarte de un tercer piso y salir corriendo como si nada. Y la segunda es forzar el rol de otro jugador sin darle posibilidad de reaccionar, por ejemplo poner en un comando que le quitas la cartera de un puñetazo sin que la otra persona pueda defenderse.`,
            `Pues mira, Powergaming es cuando rompes las leyes de la física o abusas de las mecánicas del juego para tener ventaja. Si sufres un accidente frontal a ciento cincuenta kilómetros por hora contra un muro, tienes la obligación de rolear el choque y los dolores, no puedes seguir conduciendo como si tu coche fuera un tanque.`,
            `¡Básicamente crack, Powergaming es cualquier acción que no tenga coherencia humana real! Desde llevar cinco fusiles de asalto escondidos en el bolsillo hasta obligar a otro usuario a aceptar una acción tuya sin que pueda resistirse ni rolear su parte.`
        ]);
    }

    // Concepto: METAGAMING (MG)
    if (/\b(mg|metagaming|meta gaming|meta-gaming)\b/i.test(lower)) {
        return pickRandom([
            `¡Metagaming es uno de los fallos más sancionados en el servidor! Consiste en utilizar cualquier tipo de información que has obtenido fuera del juego, ya sea por canales de Discord, streams de Twitch o mensajes privados, para beneficiar a tu personaje dentro del juego cuando él realmente no tiene cómo saberlo.`,
            `Pues mira crack, si un amigo te dice por WhatsApp que la policía está haciendo una redada en el barrio y tú vas para allá preparado, estás cometiendo Metagaming porque tu personaje en el juego no ha recibido ninguna llamada ni mensaje dentro del rol. Toda información debe transmitirse exclusivamente mediante medios IC.`,
            `¡Exacto fenómeno! Metagaming es mezclar lo OOC con lo IC. Por ejemplo, ver el nombre que un jugador tiene arriba de su cabeza y llamarle por su nombre real sin haberle conocido antes en persona dentro del servidor.`
        ]);
    }

    // Concepto: VDM (Vehicle Deathmatch)
    if (/\b(vdm|vehicle deathmatch|atropellar|carkill|car kill)\b/i.test(lower)) {
        return pickRandom([
            `¡El VDM es utilizar cualquier vehículo, ya sea coche, moto o camión, como si fuera un arma letal para atropellar o embestir a otros jugadores o a sus vehículos sin un motivo de peso ni un rol previo que lo justifique!`,
            `Pues mira, el coche sirve para desplazarte por la ciudad, no para ir por las aceras llevándote a la gente por delante. Atropellar a alguien de forma intencionada para matarlo o quitarle ventaja en un tiroteo está totalmente prohibido en Vallecas RP.`,
            `¡Claro crack! El Vehicle Deathmatch es emplear tu vehículo de forma antideportiva para chocar, golpear o arrollar a otros usuarios. Los coches sufren averías y atropellar a alguien en la vida real tiene consecuencias penales gravísimas.`
        ]);
    }

    // Concepto: RDM (Random Deathmatch)
    if (/\b(rdm|random deathmatch|matar sin rol|deathmatch)\b/i.test(lower)) {
        return pickRandom([
            `¡El RDM consiste en agredir, disparar o matar a otro usuario de forma totalmente aleatoria, sin haber mediado palabra ni haber iniciado previamente una interacción de rol que justifique ese acto de violencia!`,
            `Pues mira, Vallecas RP no es un juego de disparos por equipos. No puedes llegar a una zona, sacar un arma y liarte a tiros con el primero que pase. Para llegar a la agresión física o armada debe existir un trasfondo, una discusión o un conflicto previo bien desarrollado.`,
            `¡Totalmente crack! RDM es asesinar sin motivo de rol. Todo tiroteo o agresión debe tener un motivo coherente dentro de la historia de tu personaje y una advertencia o diálogo que lo preceda.`
        ]);
    }

    // Concepto: PKT (Player Kill Total / Facción)
    if (/\b(pkt|pk total|player kill total|pk de faccion|pk faccional)\b/i.test(lower)) {
        return pickRandom([
            `¡El PKT o Player Kill Total es cuando tu personaje olvida de forma absoluta y permanente toda la historia, vivencias, contactos y secretos vinculados a una facción, banda o trabajo específico! Suele ocurrir cuando abandonas una banda criminal o te expulsan de una organización: tu personaje sigue vivo, pero olvida completamente a ese grupo y no puede volver a rolear nada relacionado con ellos.`,
            `Pues mira crack, el PKT se diferencia del PK normal en que es total respecto a un grupo o entorno. Pierdes todos los recuerdos de quiénes eran tus compañeros, dónde tenían la sede y qué delitos cometiste con ellos, actuando a partir de ese momento como un completo desconocido para ellos.`,
            `¡Claro fenómeno! Un PKT te permite desvincularte limpiamente de una facción para empezar una nueva etapa en la ciudad sin rencores ni información privilegiada en tu cabeza.`
        ]);
    }

    // Concepto: PK (Player Kill parcial o común)
    if (/\b(pk|player kill|playerkill)\b/i.test(lower) && !/\b(ck|pkt|total)\b/i.test(lower)) {
        return pickRandom([
            `¡El Player Kill o PK es la pérdida de memoria de los acontecimientos recientes cuando tu personaje queda inconsciente en un rol y es reanimado en el hospital! Tu personaje sigue vivo, pero olvida todo lo relacionado con esa escena concreta: quién le disparó, los motivos inmediatos o la conversación previa.`,
            `Pues mira crack, al recibir un PK tu personaje despierta en el hospital sin recordar el tiroteo o el altercado que lo llevó allí. No pierdes tus propiedades ni tu dinero, simplemente limpias la memoria de los hechos inmediatos para evitar venganzas absurdas.`,
            `¡Exacto crack! Con el PK evitas el rencor de rol. Sigues viviendo tu vida con normalidad, pero borras de tu cabeza la última situación de conflicto.`
        ]);
    }

    // Concepto: CK (Character Kill)
    if (/\b(ck|character kill|characterkill|muerte definitiva)\b/i.test(lower)) {
        return pickRandom([
            `¡El Character Kill o CK es la muerte absoluta, definitiva e irreversible de tu personaje! Su historia se cierra por completo, pierde todas sus propiedades, vehículos y relaciones, y estás obligado a crearte un personaje nuevo desde cero con otra identidad.`,
            `Pues mira, un CK puede ser voluntario, si tú mismo decides darle un final épico a tu historia, o administrativo por parte del Staff o una facción oficial si existe un expediente con motivos graves y bien justificados.`,
            `¡Hombre, el CK es lo más drástico en el roleplay! Significa que tu personaje deja de existir para siempre en la ciudad de Vallecas RP y no puedes volver a utilizar ni su nombre ni su trasfondo.`
        ]);
    }

    // Concepto: RK (Revenge Kill)
    if (/\b(rk|revenge kill|revenge killing|venganza)\b/i.test(lower)) {
        return pickRandom([
            `¡El Revenge Kill o RK es cuando tu personaje muere o cae abatido en un rol, despierta en el hospital tras el PK, y regresa directamente al lugar de los hechos a vengarse de los que le abatieron! Está totalmente prohibido porque tu personaje ha olvidado la escena y no tiene motivo para volver.`,
            `Pues mira crack, tras recibir atención médica o reaparecer, no puedes tomarte la justicia por tu mano contra quien te tumbó hace cinco minutos. Eso rompe la regla de PK y es sancionado como Revenge Kill.`
        ]);
    }

    // Concepto: FAIRPLAY
    if (/\b(fairplay|fair play|juego limpio|deportividad)\b/i.test(lower)) {
        return pickRandom([
            `¡El Fairplay o juego limpio es la esencia que hace grande a Vallecas RP! Consiste en aceptar que no siempre se puede ganar. Hay que dar pie a que los demás también disfruten del rol, ofrecer salidas creativas y no abusar de números o ventajas mecánicas para aplastar al rival.`,
            `Pues mira crack, un buen roleplayer disfruta tanto cuando gana una persecución como cuando le atrapa la policía y rolea el interrogatorio con calma. El Fairplay es priorizar la diversión colectiva sobre el ganar a toda costa.`
        ]);
    }

    // Concepto: BAD DRIVING
    if (/\b(bad driving|baddriving|conduccion temeraria|conducir mal|saltos)\b/i.test(lower)) {
        return pickRandom([
            `¡Bad Driving es conducir de una manera completamente irreal y absurda! Por ejemplo, ir a toda velocidad con un superdeportivo por lo alto de una montaña de rocas, usar escaleras como rampas para volar por los tejados, o meterse en dirección contraria sin ningún motivo de peso.`,
            `Pues mira crack, tu vehículo debe manejarse con coherencia respecto al terreno. Si vas en un turismo normal no puedes meterte monte a través como si fuera un todoterreno ni saltar puentes como si fueras de dibujos animados.`
        ]);
    }

    // Concepto: CARJACKING (CJ)
    if (/\b(carjacking|car jacking|cj|robar coche sin rol)\b/i.test(lower)) {
        return pickRandom([
            `¡El CarJacking o CJ consiste en bajar a un conductor de su vehículo a la fuerza o subirte a un coche ajeno y llevártelo sin haber realizado ningún tipo de rol o interacción previa! No puedes llegar a un semáforo, abrir la puerta y robar el coche por la cara.`,
            `Pues mira, para sustraer un vehículo con conductor dentro debes encañonarle, rolear la intimidación o usar herramientas adecuadas mediante comandos de rol con coherencia.`
        ]);
    }

    // Concepto: FORZAR ROL
    if (/\b(forzar rol|forzar el rol)\b/i.test(lower)) {
        return pickRandom([
            `¡Forzar Rol es cuando obligas a otro usuario a realizar una acción o a sufrir una consecuencia sin darle ninguna posibilidad de defenderse o responder! Por ejemplo, tirar un comando diciendo "le rompo el brazo y le quito todo" sin consultar si es posible mediante un comando de entorno.`,
            `Pues mira crack, el rol es una conversación mutua. Siempre debes dejar que la otra persona reaccione ante tus acciones para mantener el equilibrio y la deportividad.`
        ]);
    }

    // Concepto: COMANDOS /ME Y /DO
    if (/\b(me y do|comando me|comando do|\/me|\/do)\b/i.test(lower)) {
        return pickRandom([
            `¡Los comandos /me y /do son el corazón de la interpretación! El /me se utiliza exclusivamente para describir acciones físicas que realiza tu personaje y que las animaciones del juego no muestran, por ejemplo: "/me saca una cartera de su bolsillo". Y el /do se usa para describir el entorno, hacer preguntas sobre el estado de otro personaje o reflejar sensaciones, por ejemplo: "/do ¿se apreciaría el olor a pólvora?".`,
            `Pues mira crack, una regla de oro: ¡nunca se miente por /do! Mentir en un /do sobre si llevas armas o si estás consciente es considerado una falta muy grave de rol.`
        ]);
    }

    // Concepto: INICIACIÓN DE ROL / TIROTEO
    if (/\b(iniciacion|iniciar rol|iniciar tiroteo|tiroteo|iniciacion de rol)\b/i.test(lower)) {
        return pickRandom([
            `¡La Iniciación de Rol es el aviso claro e inequívoco que debes dar antes de abrir fuego o atacar a alguien! Debes hablarle con claridad, darle órdenes razonables y esperar a que responda o se niegue. No vale decir media palabra a cien metros y disparar a traición.`,
            `Pues mira, para que un tiroteo sea legal en Vallecas RP debe haber una interacción verbal clara donde la otra parte comprenda el peligro y tenga opción de defenderse o rendirse.`
        ]);
    }

    // Concepto: IC / OOC
    if (/\b(ic|ooc|in character|out of character)\b/i.test(lower)) {
        return pickRandom([
            `¡Pues mira, IC significa "In Character", es decir, todo lo que tu personaje siente, dice y experimenta dentro del juego. Y OOC es "Out of Character", cuando hablas tú como persona real a través de los canales de texto habilitados fuera del rol!`,
            `¡La distinción es fundamental crack! Nunca debes mezclar lo que te pasa a ti en la vida real con lo que le pasa a tu personaje en el servidor. Si alguien te insulta dentro del rol es a tu personaje, no a ti de forma personal.`
        ]);
    }

    // Concepto: ROL DE ENTORNO
    if (/\b(entorno|rol de entorno|ambiente|npc|ciudad)\b/i.test(lower)) {
        return pickRandom([
            `¡El Rol de Entorno es la ambientación de la ciudad! Debes tener en cuenta que Los Santos es una metrópoli con millones de habitantes, cámaras de seguridad, tráfico constante y comisarías cerca, aunque en tu pantalla no veas a otros jugadores en ese momento.`,
            `Pues mira crack, cometer un secuestro o un tiroteo en plena Gran Vía o enfrente del banco central no es realista a menos que rolees la llamada a la policía o la presencia de testigos que alertarían a las autoridades de inmediato.`
        ]);
    }

    // Concepto: EVASIÓN DE ROL
    if (/\b(evasion|evadir|evasion de rol|desconexion|tirar de cable)\b/i.test(lower)) {
        return pickRandom([
            `¡Evasión de rol es desconectarte del juego, forzar un error, suicidarte o huir deliberadamente de una situación que no te favorece para evitar ser arrestado, robado o sancionado! Está castigado severamente por el Staff.`,
            `¡Totalmente crack! Aunque la situación en el rol sea desfavorable para ti, debes continuar el rol hasta el final con deportividad y respeto hacia los demás compañeros.`
        ]);
    }

    // Concepto: ZONA SEGURA / SAFEZONE
    if (/\b(safezone|safe zone|zona segura|hospital|comisaria)\b/i.test(lower)) {
        return pickRandom([
            `¡Una Zona Segura es un punto neurálgico del mapa, como los hospitales, las comisarías de policía o los garajes centrales, donde está estrictamente prohibido cometer cualquier acto delictivo, sacar armas, secuestrar o iniciar altercados!`,
            `Pues mira, si alguien está escapando de un tiroteo o persecución, no puede refugiarse en una Zona Segura para evitar que le atrapen, ya que eso se considera evasión de rol.`
        ]);
    }

    // Concepto: QUÉ ES EL ROLEPLAY / QUÉ ES EL ROL
    if (/\b(qu[eé]\s+es\s+(el\s+)?rol|qu[eé]\s+es\s+(el\s+)?roleplay)\b/i.test(lower)) {
        return pickRandom([
            `¡El Roleplay es el arte de crear un personaje con su propia psicología, historia de vida, virtudes y defectos, e interpretarlo dentro de un mundo virtual interactuando con los demás como si fuera una película interactiva en vivo!`,
            `Pues mira, no se trata de ganar o acumular dinero, sino de generar historias apasionantes, respetar las normativas y convivir con la comunidad de forma inmersiva y divertida.`
        ]);
    }

    // Concepto: QUÉ ES VALLECAS RP
    if (/\b(vallecas rp|servidor|este server)\b/i.test(lower)) {
        return `¡Vallecas RP es una comunidad española de FiveM dedicada al rol serio y de calidad, con sistemas avanzados, economía equilibrada y un equipo de Staff comprometido con la mejor experiencia para todos!`;
    }

    // Preguntas de HORA o FECHA
    if (/\b(hora|qu[eé]\s+hora|tiempo)\b/i.test(lower)) {
        return `¡Pues mira, ahora mismo son exactamente las ${timeString} de la noche!`;
    }
    if (/\b(d[ií]a|fecha|hoy)\b/i.test(lower)) {
        return `¡Hoy estamos a ${dateString}!`;
    }

    // SALUDOS / ESTADO DE ÁNIMO
    if (/\b(c[oó]mo\s+est[aá]s|qu[eé]\s+tal|c[oó]mo\s+andas|c[oó]mo\s+te\s+va)\b/i.test(lower)) {
        return pickRandom([
            `¡De lujo crack! Aquí al pie del cañón en el Discord de Vallecas RP, ¿tú qué tal llevas el día por la ciudad?`,
            `¡Todo genial amigo! Listo para resolver cualquier duda de rol o normativa que tengas, dime qué necesitas.`,
            `¡Muy bien hombre! Con ganas de buen rol y de ayudar a la comunidad, ¿qué te cuentas?`
        ]);
    }

    if (/\b(hola|buenas|hey|qu[eé]\s+pasa|saludos)\b/i.test(lower)) {
        return pickRandom([
            `¡Muy buenas crack! ¿Qué duda tienes sobre las normativas de rol?`,
            `¡Hola amigo! Dime qué concepto necesitas repasar y te lo explico al detalle.`,
            `¡Qué pasa fenómeno! Te escucho alto y claro, cuéntame qué tienes en mente.`
        ]);
    }

    // DESPEDIDAS
    if (/\b(adi[oó]s|hasta luego|chao|me voy|buenas noches|nos vemos)\b/i.test(lower)) {
        return `¡Venga crack, un placer charlar contigo! ¡Que pases muy buena noche y disfruta mucho del rol en Vallecas RP!`;
    }

    // AGRADECIMIENTOS
    if (/\b(gracias|muchas gracias|te lo agradezco|crack|genio|m[aá]quina)\b/i.test(lower)) {
        return `¡De nada hombre, para eso estamos! ¡A darle duro a la ciudad y a disfrutar!`;
    }

    // 2. MOTOR LLM COMPLEMENTARIO (Google Gemini Flash) para preguntas abiertas
    if (geminiKey) {
        const geminiModels = ['gemini-3.5-flash', 'gemini-3.7-flash', 'gemini-3.8-flash', 'gemini-3.1-flash-lite'];
        for (const model of geminiModels) {
            try {
                const controller = new AbortController();
                const timeoutId = setTimeout(() => controller.abort(), 3500);

                const systemPrompt = `Eres el asistente de voz de VALLECAS RP en Discord. Hablas en español de España de forma 100% natural, coloquial, amigable y fluida (usa ¡!, expresiones como "¡Hombre!", "Pues mira,", "Básicamente...").
Hora actual: ${timeString}.
Responde de forma clara y hablada en 2 o 3 frases explicativas con ritmo humano.`;

                const contents = [
                    { role: 'user', parts: [{ text: `Instrucción: ${systemPrompt}` }] },
                    { role: 'model', parts: [{ text: '¡Entendido! Responderé de forma 100% humana y hablada en español de España con explicaciones ricas.' }] }
                ];

                if (history && history.length > 0) {
                    for (const h of history.slice(-4)) {
                        contents.push({
                            role: h.role === 'assistant' ? 'model' : 'user',
                            parts: [{ text: h.content }]
                        });
                    }
                }

                contents.push({ role: 'user', parts: [{ text: userPrompt }] });

                const res = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${geminiKey}`, {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({
                        contents,
                        generationConfig: {
                            maxOutputTokens: 220,
                            temperature: 0.85
                        }
                    }),
                    signal: controller.signal
                });
                clearTimeout(timeoutId);

                if (res.ok) {
                    const data = await res.json();
                    const text = data?.candidates?.[0]?.content?.parts?.[0]?.text;
                    if (text && text.trim().length > 0) {
                        return text.trim();
                    }
                }
            } catch (e) { }
        }
    }

    // Respuesta inteligente contextual
    if (cleanInput.length > 5) {
        return `¡Entendido crack! Pues sobre "${cleanInput.substring(0, 35)}", la clave en Vallecas RP es mantener siempre la máxima inmersión y respetar el rol de todos los compañeros en la ciudad. ¡Dime si quieres que profundicemos en algún concepto en particular!`;
    }

    return `¡Te escucho perfectamente crack! Pregúntame sobre cualquier normativa como valorar vida, PG, MG o VDM y te lo explico con todo detalle.`;
}

// Reproducir audio TTS de alta fidelidad, fluido, masculino y con entonación natural de España
function playTtsResponseInVoice(text, connection, player) {
    return new Promise(async (resolve) => {
        if (!text || !connection || !player) return resolve();
        try {
            // Limpiar formato y caracteres extraños
            const cleanText = text.replace(/[*_~`#"]/g, '').trim().substring(0, 1000);
            if (!cleanText) return resolve();

            const tempFile = path.join(__dirname, `tts_${Date.now()}_${Math.floor(Math.random() * 1000)}.mp3`);
            let fileGenerated = false;

            // 1. ELEVENLABS (Si se configura ELEVENLABS_API_KEY en variables de entorno)
            const elevenKey = process.env.ELEVENLABS_API_KEY;
            if (elevenKey && elevenKey.trim().length > 10) {
                try {
                    // Cache inteligente en disco: si ya explicó esta frase antes, no gasta créditos
                    const crypto = require('crypto');
                    const textHash = crypto.createHash('md5').update(cleanText).digest('hex');
                    const cacheDir = path.join(__dirname, 'cache_audio');
                    if (!fs.existsSync(cacheDir)) fs.mkdirSync(cacheDir, { recursive: true });
                    const cachedFilePath = path.join(cacheDir, `${textHash}.mp3`);

                    if (fs.existsSync(cachedFilePath)) {
                        fs.copyFileSync(cachedFilePath, tempFile);
                        fileGenerated = true;
                        console.log(`🔊 [VOZ ELEVENLABS CACHÉ GRATIS] Reutilizando audio guardado (0 créditos consumidos)`);
                    } else {
                        // ID de voz de ElevenLabs (por defecto Roger CwhRBWXzGAHq8TQ4Fs17 o configurable en ELEVENLABS_VOICE_ID)
                        const voiceId = process.env.ELEVENLABS_VOICE_ID || 'CwhRBWXzGAHq8TQ4Fs17';
                        const elevenRes = await fetch(`https://api.elevenlabs.io/v1/text-to-speech/${voiceId}`, {
                            method: 'POST',
                            headers: {
                                'Content-Type': 'application/json',
                                'xi-api-key': elevenKey.trim()
                            },
                            body: JSON.stringify({
                                text: cleanText,
                                model_id: 'eleven_multilingual_v2',
                                voice_settings: {
                                    stability: 0.5,
                                    similarity_boost: 0.75
                                }
                            })
                        });

                        if (elevenRes.ok) {
                            const audioBuf = Buffer.from(await elevenRes.arrayBuffer());
                            fs.writeFileSync(tempFile, audioBuf);
                            fs.writeFileSync(cachedFilePath, audioBuf); // Guardar en caché para siempre
                            fileGenerated = true;
                            console.log(`🔊 [VOZ ELEVENLABS ÉXITO] Audio neuronal generado y guardado en caché (${audioBuf.length} bytes)`);
                        } else {
                            const errTxt = await elevenRes.text().catch(() => '');
                            console.warn(`⚠️ [ELEVENLABS ERROR ${elevenRes.status}]: ${errTxt.substring(0, 150)}`);
                        }
                    }
                } catch (e) {
                    console.warn(`⚠️ [ELEVENLABS ERROR]: ${e.message}`);
                }
            }

            // 2. Generación mediante la CLI oficial de edge-tts (es-ES-AlvaroNeural, Hombre Español)
            if (!fileGenerated) {
                const { spawn } = require('child_process');
                const runEdgeTtsCli = (pythonCmd) => {
                    return new Promise((res) => {
                        let errOutput = '';
                        const proc = spawn(pythonCmd, [
                            '-m', 'edge_tts',
                            '--voice', 'es-ES-AlvaroNeural',
                            '--rate', '+20%',
                            '--pitch', '+0Hz',
                            '--text', cleanText,
                            '--write-media', tempFile
                        ]);
                        proc.stderr.on('data', (d) => { errOutput += d.toString(); });
                        proc.on('close', (code) => {
                            if (code !== 0 && errOutput) {
                                console.warn(`⚠️ [EDGE-TTS CLI ${pythonCmd} SALIDA ERROR]:`, errOutput.substring(0, 200));
                            }
                            res(code === 0 && fs.existsSync(tempFile));
                        });
                        proc.on('error', (e) => {
                            res(false);
                        });
                    });
                };

                // Intentar con python3, luego python
                fileGenerated = await runEdgeTtsCli('python3');
                if (!fileGenerated) {
                    fileGenerated = await runEdgeTtsCli('python');
                }
            }

            if (fileGenerated && fs.existsSync(tempFile)) {
                const resource = createAudioResource(fs.createReadStream(tempFile), {
                    inputType: StreamType.Arbitrary
                });

                let resolved = false;
                const cleanupTempFile = () => {
                    try {
                        if (fs.existsSync(tempFile)) fs.unlinkSync(tempFile);
                    } catch (e) { }
                };

                const onIdle = () => {
                    if (!resolved) {
                        resolved = true;
                        player.off(AudioPlayerStatus.Idle, onIdle);
                        setTimeout(cleanupTempFile, 1500);
                        resolve();
                    }
                };

                player.on(AudioPlayerStatus.Idle, onIdle);
                player.play(resource);
                console.log(`🔊 [VOZ NEURONAL REPRODUCIENDO]: "${cleanText.substring(0, 60)}..."`);

                setTimeout(() => {
                    if (!resolved) {
                        resolved = true;
                        player.off(AudioPlayerStatus.Idle, onIdle);
                        cleanupTempFile();
                        resolve();
                    }
                }, 35000);
                return;
            }

            // Fallback en caso extremo
            const base64Audio = await googleTTS.getAudioBase64(cleanText.substring(0, 200), {
                lang: 'es',
                slow: false,
                timeout: 6000
            });
            const audioBuffer = Buffer.from(base64Audio, 'base64');
            const audioStream = Readable.from(audioBuffer);
            const resource = createAudioResource(audioStream, { inputType: StreamType.Arbitrary });
            player.play(resource);
            console.log(`🔊 [VOZ TTS FALLBACK] Reproduciendo...`);
            setTimeout(resolve, 8000);
        } catch (err) {
            console.error('Error al reproducir TTS:', err.message);
            resolve();
        }
    });
}

// Control de procesos de música en streaming y colas activas
const activeMusicStreams = new Map();
const activeMusicQueues = new Map();

// Obtener o crear cola para un servidor
function getMusicQueue(guildId) {
    if (!activeMusicQueues.has(guildId)) {
        activeMusicQueues.set(guildId, {
            songs: [],
            isPlaying: false,
            textChannel: null,
            player: null,
            connection: null,
            lastNowPlayingMsg: null
        });
    }
    return activeMusicQueues.get(guildId);
}

// Función helper para obtener título y metadatos reales de YouTube
async function fetchYouTubeMetadata(target) {
    return new Promise((resolve) => {
        try {
            console.log(`🔎 [METADATOS YT] Obteniendo info de: "${target}"...`);
            const localBinary = path.join(__dirname, 'yt-dlp');
            let ytdlpBin = 'yt-dlp';
            let ytdlpArgs = [];

            if (fs.existsSync(localBinary)) {
                ytdlpBin = localBinary;
            } else if (process.platform === 'win32') {
                ytdlpBin = 'python';
                ytdlpArgs = ['-m', 'yt_dlp'];
            } else {
                ytdlpBin = 'python3';
                ytdlpArgs = ['-m', 'yt_dlp'];
            }

            const proc = spawn(ytdlpBin, [
                ...ytdlpArgs,
                '--extractor-args', 'youtube:player_client=android,ios,web',
                '--default-search', 'ytsearch1',
                '--no-playlist',
                '--print', '%(title)s|||%(duration_string)s|||%(uploader)s|||%(thumbnail)s|||%(webpage_url)s',
                target
            ]);
            let out = '';
            proc.stdout.on('data', d => out += d);
            proc.stderr.on('data', d => {
                const errStr = d.toString().trim();
                if (errStr && !errStr.includes('WARNING')) {
                    console.log(`⚠️ [YT-DLP INFO] ${errStr.substring(0, 100)}`);
                }
            });
            proc.on('close', (code) => {
                const parts = out.trim().split('|||');
                if (parts.length >= 2 && parts[0].trim()) {
                    const metaObj = {
                        title: parts[0].trim(),
                        duration: parts[1] ? parts[1].trim() : 'En directo',
                        uploader: parts[2] ? parts[2].trim() : 'YouTube',
                        thumbnail: parts[3] ? parts[3].trim() : null,
                        url: parts[4] ? parts[4].trim() : null
                    };
                    console.log(`✅ [METADATOS YT] Título: "${metaObj.title}" | Duración: ${metaObj.duration} | Canal: ${metaObj.uploader}`);
                    resolve(metaObj);
                } else {
                    console.log(`ℹ️ [METADATOS YT] Fallback a título directo: "${target}"`);
                    resolve({ title: target, duration: 'N/A', uploader: 'YouTube', thumbnail: null, url: null });
                }
            });
            setTimeout(() => {
                console.log(`⏱️ [METADATOS YT] Timeout superado, usando título directo.`);
                resolve({ title: target, duration: 'N/A', uploader: 'YouTube', thumbnail: null, url: null });
            }, 6000);
        } catch (e) {
            console.error('❌ [ERROR METADATOS YT]:', e.message);
            resolve({ title: target, duration: 'N/A', uploader: 'YouTube', thumbnail: null, url: null });
        }
    });
}

// Reproducir la siguiente canción en la cola
async function playNextInQueue(guildId) {
    const queue = activeMusicQueues.get(guildId);
    if (!queue || queue.songs.length === 0) {
        if (queue) {
            queue.isPlaying = false;
            if (queue.lastNowPlayingMsg) {
                queue.lastNowPlayingMsg.delete().catch(() => { });
                queue.lastNowPlayingMsg = null;
            }
        }
        console.log(`⏹️ [COLA MÚSICA] Cola vacía en servidor: ${guildId}`);
        return;
    }

    const currentSong = queue.songs[0];
    queue.isPlaying = true;

    console.log(`📋 [COLA MÚSICA] Reproduciendo siguiente tema: "${currentSong.query}" (Restantes en cola: ${queue.songs.length - 1})`);

    // Obtener metadatos reales de YouTube para el Embed
    let meta = currentSong.meta;
    if (!meta) {
        meta = await fetchYouTubeMetadata(currentSong.cleanTarget || currentSong.query);
        currentSong.meta = meta;
    }

    const res = await playMusicInVoice(currentSong.cleanTarget || currentSong.query, queue.connection, queue.player, guildId);
    if (res && res.success) {
        if (queue.textChannel) {
            // Eliminar contenedor de la canción anterior si existía para mantener el chat limpio
            if (queue.lastNowPlayingMsg) {
                queue.lastNowPlayingMsg.delete().catch(() => { });
                queue.lastNowPlayingMsg = null;
            }

            const logoPath = getLogoPath();
            const files = [];
            if (fs.existsSync(logoPath)) files.push(new AttachmentBuilder(logoPath, { name: 'logo.png' }));

            const musicEmbed = new EmbedBuilder()
                .setColor(0xD900FF) // Morado / Violeta Eléctrico Premium
                .setAuthor({
                    name: 'REPRODUCTOR DE MÚSICA • VALLECAS RP',
                    iconURL: fs.existsSync(logoPath) ? 'attachment://logo.png' : client.user.displayAvatarURL()
                })
                .setTitle(`🎶 ${meta.title || currentSong.query}`)
                .setDescription(
                    `👤 **Pedida por:** ${currentSong.requester}\n` +
                    `⏱️ **Duración:** \`${meta.duration}\`\n` +
                    `📺 **Canal:** \`${meta.uploader}\`\n` +
                    `📑 **En Cola:** \`${queue.songs.length - 1} canciones restantes\``
                )
                .setFooter({ text: 'VALLECAS RP Music • Usa !skip para saltar | !stop para detener' })
                .setTimestamp();

            if (meta.url) {
                musicEmbed.setURL(meta.url);
            }
            if (meta.thumbnail) {
                musicEmbed.setThumbnail(meta.thumbnail);
            }

            queue.lastNowPlayingMsg = await queue.textChannel.send({ embeds: [musicEmbed], files }).catch((err) => {
                console.error('❌ [ERROR ENVIAR EMBED REPRODUCCIÓN]:', err.message);
                return null;
            });
            console.log(`✅ [EMBED ENVIADO] Contenedor de reproducción publicado en canal.`);
        }
    } else {
        console.error(`❌ [FALLO REPRODUCCIÓN]: No se pudo reproducir "${currentSong.query}". Mensaje: ${res?.message}`);
        if (queue.textChannel) {
            const logoPath = getLogoPath();
            const files = [];
            if (fs.existsSync(logoPath)) files.push(new AttachmentBuilder(logoPath, { name: 'logo.png' }));

            const errEmbed = new EmbedBuilder()
                .setColor(0xE74C3C)
                .setAuthor({
                    name: 'REPRODUCTOR DE MÚSICA • VALLECAS RP',
                    iconURL: fs.existsSync(logoPath) ? 'attachment://logo.png' : client.user.displayAvatarURL()
                })
                .setDescription(`❌ **No se pudo reproducir:** \`${currentSong.query}\`\n⏭️ *Saltando al siguiente tema en cola...*`);

            queue.textChannel.send({ embeds: [errEmbed], files })
                .then(m => setTimeout(() => m.delete().catch(() => { }), 3500))
                .catch(() => { });
        }
        queue.songs.shift();
        playNextInQueue(guildId);
    }
}

// Actualizar dinámicamente el Embed de la canción en reproducción (contador de cola en tiempo real)
async function updateNowPlayingEmbed(guildId) {
    const queue = activeMusicQueues.get(guildId);
    if (!queue || !queue.lastNowPlayingMsg || queue.songs.length === 0) return;

    const currentSong = queue.songs[0];
    const meta = currentSong.meta || { title: currentSong.query, duration: 'N/A', uploader: 'YouTube' };
    const remainingCount = Math.max(0, queue.songs.length - 1);

    const logoPath = getLogoPath();

    const musicEmbed = new EmbedBuilder()
        .setColor(0xD900FF) // Morado / Violeta Eléctrico Premium
        .setAuthor({
            name: 'REPRODUCTOR DE MÚSICA • VALLECAS RP',
            iconURL: fs.existsSync(logoPath) ? 'attachment://logo.png' : client.user.displayAvatarURL()
        })
        .setTitle(`🎶 ${meta.title || currentSong.query}`)
        .setDescription(
            `👤 **Pedida por:** ${currentSong.requester}\n` +
            `⏱️ **Duración:** \`${meta.duration}\`\n` +
            `📺 **Canal:** \`${meta.uploader}\`\n` +
            `📑 **En Cola:** \`${remainingCount} canciones restantes\``
        )
        .setFooter({ text: 'VALLECAS RP Music • Usa !skip para saltar | !stop para detener' })
        .setTimestamp();

    if (meta.url) musicEmbed.setURL(meta.url);
    if (meta.thumbnail) musicEmbed.setThumbnail(meta.thumbnail);

    await queue.lastNowPlayingMsg.edit({ embeds: [musicEmbed] }).catch((e) => {
        console.error('⚠️ [ERROR EDITAR EMBED EN COLA]:', e.message);
    });
    console.log(`📝 [EMBED EDITADO] Contenedor actualizado: ${remainingCount} canciones en cola`);
}

// Reproducir música o canciones en streaming en el canal de voz usando yt-dlp & FFmpeg
async function playMusicInVoice(query, connection, player, guildId) {
    return new Promise(async (resolve) => {
        try {
            // Detener cualquier proceso de música anterior en este servidor
            if (guildId && activeMusicStreams.has(guildId)) {
                const prev = activeMusicStreams.get(guildId);
                try { if (prev.ytdlp) prev.ytdlp.kill(); } catch (e) { }
                try { if (prev.ffmpeg) prev.ffmpeg.kill(); } catch (e) { }
                activeMusicStreams.delete(guildId);
            }

            let cleanTarget = query.trim();
            const isUrl = cleanTarget.startsWith('http://') || cleanTarget.startsWith('https://');

            if (isUrl) {
                // Si es un enlace de YouTube, quitar parámetros de listas de reproducción para reproducir el vídeo individual
                if (cleanTarget.includes('youtube.com/watch') || cleanTarget.includes('youtu.be/')) {
                    cleanTarget = cleanTarget.split('&')[0];
                }
            } else {
                cleanTarget = cleanTarget.replace(/[.,/#!$%^&*;:{}=\-_`~()?"']/g, ' ').trim();
            }

            console.log(`🎵 [MÚSICA] Iniciando yt-dlp y FFmpeg para: "${cleanTarget}"...`);

            // Extraer el stream de audio directo mediante yt-dlp (Soporte 100% oficial y actualizado)
            const localBinary = path.join(__dirname, 'yt-dlp');
            let ytdlpBin = 'yt-dlp';
            let ytdlpArgs = [];

            if (fs.existsSync(localBinary)) {
                ytdlpBin = localBinary;
            } else if (process.platform === 'win32') {
                ytdlpBin = 'python';
                ytdlpArgs = ['-m', 'yt_dlp'];
            } else {
                ytdlpBin = 'python3';
                ytdlpArgs = ['-m', 'yt_dlp'];
            }

            const ytdlpProcess = spawn(ytdlpBin, [
                ...ytdlpArgs,
                '--extractor-args', 'youtube:player_client=android,ios,web',
                '--no-progress',
                '-f', 'ba/b',
                '--default-search', 'ytsearch1',
                '--no-playlist',
                '-o', '-',
                cleanTarget
            ]);

            const ffmpegProcess = spawn(ffmpegStatic, [
                '-i', 'pipe:0',
                '-analyzeduration', '0',
                '-loglevel', '0',
                '-f', 's16le',
                '-ar', '48000',
                '-ac', '2',
                'pipe:1'
            ]);

            if (guildId) {
                activeMusicStreams.set(guildId, { ytdlp: ytdlpProcess, ffmpeg: ffmpegProcess });
            }

            ytdlpProcess.stdout.pipe(ffmpegProcess.stdin);

            ffmpegProcess.stdin.on('error', () => { });
            ytdlpProcess.stdin.on('error', () => { });
            ytdlpProcess.stderr.on('data', (d) => {
                const msg = d.toString().trim();
                // Ocultar mensajes normales de porcentaje y avisos internos de YouTube
                if (msg && !msg.includes('WARNING') && !msg.includes('[download]') && !msg.includes('[youtube]') && !msg.includes('[info]')) {
                    console.log(`⚠️ [YT-DLP]: ${msg.substring(0, 100)}`);
                }
            });

            let streamStarted = false;
            ffmpegProcess.stdout.once('data', () => {
                streamStarted = true;
                const resource = createAudioResource(ffmpegProcess.stdout, {
                    inputType: StreamType.Raw
                });
                player.play(resource);
                console.log(`▶️ [MÚSICA REPRODUCIENDO] Stream de audio iniciado correctamente: "${cleanTarget}"`);
                resolve({ success: true, title: cleanTarget });
            });

            setTimeout(() => {
                if (!streamStarted) {
                    try { ytdlpProcess.kill(); } catch (e) { }
                    try { ffmpegProcess.kill(); } catch (e) { }
                    console.error(`⏱️ [MÚSICA TIMEOUT] No se recibió audio de YouTube tras 12s para: "${cleanTarget}"`);
                    resolve({ success: false, message: 'No se pudo cargar la canción en este momento.' });
                }
            }, 12000);

            ytdlpProcess.on('error', (err) => {
                console.error('❌ [ERROR PROCESO YT-DLP]:', err.message);
                if (!streamStarted) resolve({ success: false, message: 'Hubo un error al buscar la canción en YouTube.' });
            });
        } catch (err) {
            console.error('❌ [ERROR GENERAL STREAM MÚSICA]:', err);
            resolve({ success: false, message: 'Hubo un error al procesar el audio de YouTube.' });
        }
    });
}

// Evaluación de Calidad de Respuestas Orales
function evaluateVoiceInterviewContent(transcripts) {
    const fullText = transcripts.join(' ');
    const lower = fullText.toLowerCase();
    const words = fullText.split(/\s+/).filter(w => w.length > 0);

    // Detección de conceptos clave de rol y FiveM en la entrevista oral
    const conceptsFound = [];
    if (/\b(valorar|valoracion|valoro|vida|arma|apuntan|miedo)\b/i.test(lower)) conceptsFound.push('Valoración de Vida');
    if (/\b(ic|ooc|in character|out of character)\b/i.test(lower)) conceptsFound.push('Canales IC / OOC');
    if (/\b(entorno|llamar|policia|madero|denunciar|testigo)\b/i.test(lower)) conceptsFound.push('Rol de Entorno');
    if (/\b(pk|ck|muerte|memoria|olvidar|perdida)\b/i.test(lower)) conceptsFound.push('Concepto PK / CK');
    if (/\b(pg|powergaming|vdm|rdm|failrp)\b/i.test(lower)) conceptsFound.push('Normativa Anti-Rol');
    if (/\b(taller|mecanico|curro|repartidor|policia|banda|mafia)\b/i.test(lower)) conceptsFound.push('Historia / Oficio');

    let fluidezRating = '🟢 Fluida y Natural';
    if (words.length < 15) {
        fluidezRating = '🔴 Muy Escasa / Silenciosa';
    } else if (words.length < 40) {
        fluidezRating = '🟡 Breve / Respuestas cortas';
    }

    let recomendacion = '✅ Apto para ingresar (Respuestas coherentes)';
    if (conceptsFound.length < 2 && words.length < 30) {
        recomendacion = '⚠️ Dudoso / Se recomienda profundizar en preguntas';
    }

    return {
        wordCount: words.length,
        conceptsFound,
        fluidezRating,
        recomendacion,
        summaryText: fullText.length > 400 ? fullText.substring(0, 400) + '...' : fullText
    };
}

client.once(Events.ClientReady, async () => {
    try {
        console.log(`\n==================================================`);
        console.log(`🤖  VALLECAS RP - SISTEMA DE WHITELIST Y AUDITORÍA  🤖`);
        console.log(`==================================================`);
        console.log(`🟢 [ESTADO]      Bot conectado como: ${client.user.tag}`);
        console.log(`👑 [CREADOR]     ID: ${OWNER_ID}`);
        console.log(`📥 [SOLICITUDES] ${botConfig.CHANNEL_SOLICITUDES_ID ? `<#${botConfig.CHANNEL_SOLICITUDES_ID}>` : 'Todos los canales'}`);
        console.log(`✅ [APROBADOS]   ${botConfig.CHANNEL_APROBADOS_ID ? `<#${botConfig.CHANNEL_APROBADOS_ID}>` : 'No configurado'}`);
        console.log(`🎙️ [ENTREVISTAS] ${botConfig.CHANNEL_ENTREVISTAS_ID ? `<#${botConfig.CHANNEL_ENTREVISTAS_ID}>` : 'No configurado'}`);
        console.log(`🎮 [FIVEM]       IP: ${botConfig.FIVEM_SERVER_IP} (CFX: ${botConfig.FIVEM_CFX_CODE})`);
        console.log(`🖼️ [LOGO CARGADO]  Ruta: ${getLogoPath()}`);
        console.log(`==================================================\n`);

        // Función para actualizar la presencia del bot (siempre en estado Online 🟢)
        const updateBotPresence = async () => {
            try {
                client.user.setPresence({
                    activities: [{
                        name: 'Kevin Sanchez ツ',
                        type: ActivityType.Playing
                    }],
                    status: 'online'
                });
            } catch (err) { }
        };

        // Aplicar apodo propio de cada servidor (en Vallecas RP -> VALLECAS RP; en otros -> su propio BRAND_NAME)
        try {
            guildManager.detectPrimaryGuildId();
            for (const guild of client.guilds.cache.values()) {
                const me = guild.members.me;
                if (!me || !me.permissions.has('ChangeNickname')) continue;
                if (guildManager.isPrimaryGuild(guild.id)) {
                    await me.setNickname('VALLECAS RP').catch(() => { });
                } else {
                    const gCfg = guildManager.getGuildConfig(guild.id);
                    if (gCfg.BRAND_NAME && gCfg.BRAND_NAME.trim()) {
                        await me.setNickname(gCfg.BRAND_NAME.trim().slice(0, 32)).catch(() => { });
                    }
                }
            }
        } catch (nickErr) { }

        // 1. Actualización inicial de presencia (en segundo plano)
        updateBotPresence().catch(() => { });

        // 2. Comprobar y actualizar jugadores cada 15 segundos
        setInterval(updateBotPresence, 15000);

        // 4. Auto-calibración de patrones de IA y lenguaje humano desde el canal de solicitudes
        autoBootstrapChannelHistory().catch(err => {
            console.error('⚠️ [IA BOOTSTRAP ERROR]:', err);
        });

        // 5. Sincronizar y publicar cualquier WL aprobada/denegada pendiente de anunciarse
        setTimeout(() => {
            syncMissingWlDecisions().catch(() => { });
        }, 3000);
        setInterval(() => {
            syncMissingWlDecisions().catch(() => { });
        }, 30000);

        // 6. Sincronizar al momento las valoraciones del canal y actualizar el panel de Tops
        setTimeout(async () => {
            try {
                console.log('🏆 [AUTO-SYNC TOPS] Sincronizando valoraciones del canal de Staff al encender...');
                await syncStaffRatingsFromChannel();
                await updateStaffTopRankingPanel();
            } catch (syncErr) {
                console.error('⚠️ [ERROR AUTO-SYNC TOPS]:', syncErr);
            }
        }, 4000);

        console.log(`\n🟢 [SISTEMA LISTO] Bot conectado y 100% operativo en Vallecas RP. ¡Listo para recibir comandos! 🚀\n`);
    } catch (readyErr) {
        console.error('❌ Error en evento Ready:', readyErr);
    }
});

// Función de Auto-Calibración que lee el historial real de solicitudes en el canal (100 formularios recientes)
async function autoBootstrapChannelHistory() {
    try {
        const channelId = botConfig.CHANNEL_SOLICITUDES_ID || '1517530849661288455';
        const channel = await client.channels.fetch(channelId).catch(() => null);
        if (!channel) return;

        console.log(`🧠 [AUTO-CALIBRACIÓN] Escaneando las 100 WLs más recientes en #${channel.name} (${channelId})...`);

        const messages = await channel.messages.fetch({ limit: 100 }).catch(() => null);
        if (!messages || messages.size === 0) return;

        const allMessages = Array.from(messages.values());

        let learned = 0;
        for (const msg of allMessages) {
            let fullMsgText = `${msg.content || ''}\n`;
            if (msg.embeds && msg.embeds.length > 0) {
                for (const embed of msg.embeds) {
                    fullMsgText += `${embed.title || ''}\n${embed.description || ''}\n`;
                    if (embed.fields) {
                        for (const f of embed.fields) fullMsgText += `${f.name}: ${f.value}\n`;
                    }
                }
            }

            const isAprob = /Decisi[oó]n[:\s*]+Aprobada|Whitelist Solicitud Aprobada|¡?WHITELIST APROBADA!?/i.test(fullMsgText);
            const isDeneg = /Decisi[oó]n[:\s*]+Denegada|Whitelist Solicitud Denegada|¡?WHITELIST DENEGADA!?/i.test(fullMsgText);

            if (isAprob || isDeneg) {
                const decision = isAprob ? 'APROBADA' : 'DENEGADA';
                const userMatch = fullMsgText.match(/<@!?(\d{17,20})>/) || fullMsgText.match(/Solicitante[:\s*]+@?([^\n\r]+)/i);
                const userKey = userMatch ? (userMatch[1] ? `<@${userMatch[1]}>` : `@${userMatch[1]}`) : `Hist_${msg.id}`;
                const formKey = `${msg.id}_${decision}`;

                const currentAiData = getAiFeedbackData();
                if (currentAiData.processedFormIds && currentAiData.processedFormIds[formKey]) {
                    continue; // Ya aprendida previamente, no duplicar
                }

                registerFeedbackOutcome(userKey, decision, fullMsgText, false, formKey);
                learned++;
            }
        }

        const data = getAiFeedbackData();
        rebuildContrastivePatterns(data);
        saveAiFeedbackData(data);
        console.log(`✅ [AUTO-CALIBRACIÓN COMPLETADA] Formularios nuevos procesados: ${learned} de ${allMessages.length} leídos | Total en base: ${data.totalSamples || 0} | Clichés IA: ${Object.keys(data.learnedClichés || {}).length} | Patrones humanos: ${Object.keys(data.learnedHumanPatterns || {}).length}`);
    } catch (e) {
        console.error('⚠️ Error en autoBootstrapChannelHistory:', e.message);
    }
}

// Función para sincronizar y enviar cualquier Whitelist reciente que haya sido aprobada o denegada en el canal de solicitudes y que aún no tenga su anuncio
async function syncMissingWlDecisions() {
    try {
        const solChanId = botConfig.CHANNEL_SOLICITUDES_ID || '1517530849661288455';
        const aprobChanId = botConfig.CHANNEL_APROBADOS_ID || '1550880724930797610';
        const solChan = await client.channels.fetch(solChanId).catch(() => null);
        const aprobChan = await client.channels.fetch(aprobChanId).catch(() => null);
        if (!solChan || !aprobChan) return;

        console.log(`🔄 [SINCRONIZACIÓN WL] Revisando las solicitudes recientes en #${solChan.name}...`);
        const solMsgs = await solChan.messages.fetch({ limit: 30 }).catch(() => null);
        if (!solMsgs || solMsgs.size === 0) return;

        const aprobMsgs = await aprobChan.messages.fetch({ limit: 50 }).catch(() => null);
        const sentAprobTexts = aprobMsgs ? Array.from(aprobMsgs.values()).map(m => `${m.content || ''} ${m.embeds?.[0]?.description || ''} ${m.embeds?.[0]?.title || ''}`) : [];

        // Procesar de las más antiguas a las más recientes
        const sortedSol = Array.from(solMsgs.values()).reverse();
        for (const msg of sortedSol) {
            let fullText = `${msg.content || ''}\n`;
            if (msg.embeds && msg.embeds.length > 0) {
                for (const embed of msg.embeds) {
                    fullText += `${embed.title || ''}\n${embed.description || ''}\n`;
                    if (embed.fields) {
                        for (const f of embed.fields) fullText += `${f.name}: ${f.value}\n`;
                    }
                }
            }

            const isAprob = /Decisi[oó]n[:\s*]+Aprobada|Whitelist Solicitud Aprobada|¡?WHITELIST APROBADA!?|Tu Whitelist ha sido aprobada|ha sido Aprobada/i.test(fullText);
            const isDeneg = /Decisi[oó]n[:\s*]+Denegada|Whitelist Solicitud Denegada|¡?WHITELIST DENEGADA!?|Tu Whitelist ha sido denegada|ha sido Denegada/i.test(fullText);

            if (!isAprob && !isDeneg) continue;

            // Extraer usuario
            let userMention = null;
            const kingMatch = fullText.match(/La solicitud de (?:📋 )?Whitelist de ([^\n\r]+?) ha sido (?:Aprobada|Denegada)/i);
            if (kingMatch) {
                const idMatch = kingMatch[1].match(/<@!?(\d{17,20})>/);
                userMention = idMatch ? `<@${idMatch[1]}>` : `@${kingMatch[1].replace(/^[^\w@]+/, '').trim()}`;
            }
            if (!userMention) {
                const idMatch = fullText.match(/<@!?(\d{17,20})>/);
                if (idMatch) userMention = `<@${idMatch[1]}>`;
            }
            if (!userMention) {
                const solMatch = fullText.match(/Solicitante[:\s*]+@?([^\n\r]+)/i);
                if (solMatch) userMention = `@${solMatch[1].trim()}`;
            }

            if (!userMention) continue;

            // Extraer staff
            let staffName = 'Equipo de Staff';
            const staffMatch = fullText.match(/Decidido Por[:\s*]+([^\n\r]+)/i);
            if (staffMatch) staffName = staffMatch[1].trim();

            const userIdOnly = userMention.match(/\d{17,20}/)?.[0] || null;
            const cleanUserName = userMention.replace(/[<@!>]/g, '').trim().toLowerCase();

            // Comprobar si ya existe un mensaje para este formulario en aprobados
            const alreadyInAprobados = sentAprobTexts.some(txt => {
                if (userIdOnly && txt.includes(userIdOnly)) return true;
                if (cleanUserName && cleanUserName.length > 2 && txt.toLowerCase().includes(cleanUserName)) return true;
                return false;
            });

            if (!alreadyInAprobados) {
                console.log(`📢 [SINCRONIZACIÓN WL] Enviando anuncio pendiente para ${userMention} (${isAprob ? 'APROBADA' : 'DENEGADA'})...`);
                if (isAprob) {
                    await sendApprovedNotification({ userMention, staffName });
                } else {
                    await sendDeniedNotification({ userMention, staffName });
                }
            }
        }
    } catch (e) {
        console.error('Error en syncMissingWlDecisions:', e.message);
    }
}

// ==========================================
function normalizeUserKey(userMention) {
    if (!userMention) return 'unknown_user';
    const str = String(userMention).trim();
    // 1. Extraer ID numérico si existe
    const idMatch = str.match(/\d{17,20}/);
    if (idMatch) return `id_${idMatch[0]}`;
    // 2. Extraer nombre limpio alfanumérico eliminando menciones, emojis y caracteres especiales
    const clean = str.replace(/<@!?[^>]+>/g, '').replace(/[<@!>#*`~|\s]/g, '').replace(/[^\p{L}\p{N}_]/gu, '').toLowerCase();
    return clean.length > 0 ? `name_${clean}` : 'unknown_user';
}

async function sendApprovedNotification({ userMention, staffName = 'Equipo de Staff' }) {
    const targetChannelId = botConfig.CHANNEL_APROBADOS_ID || '1550880724930797610';
    const targetChannel = await client.channels.fetch(targetChannelId).catch(err => {
        console.error(`❌ [ERROR CANAL] No se pudo obtener el canal con ID ${targetChannelId}:`, err.message);
        return null;
    });

    if (!targetChannel) {
        throw new Error(`No se pudo acceder al canal con ID ${targetChannelId}`);
    }

    const normUser = normalizeUserKey(userMention);
    const rawUserId = userMention.match(/\d{17,20}/)?.[0] || null;
    const userLockKey = `${normUser}_APROBADA`;
    const lastTime = recentWlDecisionsSet.get(userLockKey);
    // 🛡️ Ventana anti-duplicado en memoria: 15 segundos (bloquea eventos gemelos simultáneos sin bloquear WLs futuras)
    if (lastTime && (Date.now() - lastTime) < 15 * 1000) {
        console.log(`🛡️ [ANTI-DUPLICADO MEMORIA] Aprobado para ${userMention} ya fue enviado hace ${Math.round((Date.now() - lastTime)/1000)}s. Ignorando evento simultáneo.`);
        return { success: true, duplicateBlocked: true };
    }
    recentWlDecisionsSet.set(userLockKey, Date.now());

    // 🛡️ Filtro de seguridad en canal: evitar duplicados en los últimos 15 segundos
    try {
        const recentMessages = await targetChannel.messages.fetch({ limit: 10 }).catch(() => null);
        if (recentMessages && recentMessages.size > 0) {
            const isDuplicateInChannel = recentMessages.some(m => {
                if (m.author.id !== client.user.id) return false;
                if (Date.now() - m.createdTimestamp > 15 * 1000) return false;
                const fullMsgText = `${m.content || ''} ${m.embeds?.[0]?.description || ''} ${m.embeds?.[0]?.title || ''}`;
                if (rawUserId && fullMsgText.includes(rawUserId)) return true;
                const normMsgUser = normalizeUserKey(fullMsgText);
                return (normUser !== 'unknown_user' && normMsgUser.includes(normUser.replace(/^(id_|name_)/, ''))) || fullMsgText.includes(userMention);
            });
            if (isDuplicateInChannel) {
                console.log(`🛡️ [CANAL APROBADOS] Aviso para ${userMention} ya existe simultáneo en #${targetChannel.name}. Envío duplicado evitado.`);
                return { success: true, duplicateBlocked: true };
            }
        }
    } catch (e) { }

    const imgPngPath = path.join(__dirname, 'assets', 'aprobado.png');
    const imgGifPath = path.join(__dirname, 'assets', 'aprobado.gif');
    const logoPath = getLogoPath();
    const files = [];

    if (fs.existsSync(logoPath)) {
        files.push(new AttachmentBuilder(logoPath, { name: 'logo.png' }));
    }

    const canalNormativas = `<#${botConfig.CHANNEL_NORMATIVAS_ID || '1517530848658849996'}>`;
    const canalTickets = `<#${resolveRealTicketsChannelId(client.guilds.cache.get(guildManager.DEFAULT_PRIMARY_GUILD_ID), botConfig) || '1518087100275097671'}>`;
    const canalGeneral = `<#${botConfig.CHANNEL_GENERAL_ID || '1517530849032016002'}>`;

    const embedAprobado = new EmbedBuilder()
        .setColor(0x2ECC71) // Verde esmeralda brillante
        .setAuthor({
            name: 'SISTEMA DE WHITELIST | VALLECAS RP',
            iconURL: fs.existsSync(logoPath) ? 'attachment://logo.png' : client.user.displayAvatarURL()
        })
        .setThumbnail('attachment://logo.png')
        .setTitle('🎉 ¡WHITELIST APROBADA!')
        .setDescription(
            `\u200B\n` +
            `✨ ¡Enhorabuena **${userMention}**! Tu solicitud de Whitelist ha sido aprobada con éxito por el equipo de Staff.\n\n` +
            `🏙️ Ya puedes acceder al servidor y formar parte de la comunidad de **VALLECAS RP** \uD83C\uDDEA\uD83C\uDDF8.\n\n` +
            `📝 **| Puedes consultar nuestras,**\n` +
            `> ${canalNormativas} ❗\n\n` +
            `📁 **| Si tienes dudas abre un,**\n` +
            `> ${canalTickets} ❗\n\n` +
            `🌍 **| 𝗗𝗶𝘀𝗳𝗿𝘂𝘁𝗮 𝘆 𝗱𝗶𝘃𝗶𝗲𝗿𝘁𝗲𝘁𝗲,**\n` +
            `> ${canalGeneral} ❗\n\n` +
            `\uD83C\uDDEA\uD83C\uDDF8 **| ¡Disfruta de VALLECAS RP! |** \uD83C\uDDEA\uD83C\uDDF8\n\n` +
            `👤 **Solicitante:** ${userMention}\n` +
            `🛡️ **Decidido Por:** ${staffName}`
        )
        .setFooter({
            text: 'VALLECAS RP • ¡Bienvenido a la ciudad!',
            iconURL: fs.existsSync(logoPath) ? 'attachment://logo.png' : client.user.displayAvatarURL()
        })
        .setTimestamp();

    if (fs.existsSync(imgPngPath)) {
        const attachment = new AttachmentBuilder(imgPngPath, { name: 'aprobado.png' });
        embedAprobado.setImage('attachment://aprobado.png');
        files.push(attachment);
    } else if (fs.existsSync(imgGifPath)) {
        const attachment = new AttachmentBuilder(imgGifPath, { name: 'aprobado.gif' });
        embedAprobado.setImage('attachment://aprobado.gif');
        files.push(attachment);
    }

    const sentMsg = await targetChannel.send({
        content: `# 🎉 ¡Enhorabuena ${userMention}!\n# ¡Tu Whitelist ha sido aprobada!`,
        embeds: [embedAprobado],
        files: files
    });

    console.log(`[WL APROBADA] Notificación enviada para ${userMention}`);
    return { success: true, channelId: targetChannelId, messageId: sentMsg.id };
}

async function sendDeniedNotification({ userMention, staffName = 'Equipo de Staff', reason = '' }) {
    const targetChannelId = (botConfig.CHANNEL_DENEGADOS_ID || botConfig.CHANNEL_APROBADOS_ID) || '1550880724930797610';
    const targetChannel = await client.channels.fetch(targetChannelId).catch(err => {
        console.error(`❌ [ERROR CANAL] No se pudo obtener el canal con ID ${targetChannelId}:`, err.message);
        return null;
    });

    if (!targetChannel) {
        throw new Error(`No se pudo acceder al canal con ID ${targetChannelId}`);
    }

    const normUser = normalizeUserKey(userMention);
    const rawUserId = userMention.match(/\d{17,20}/)?.[0] || null;
    const userLockKey = `${normUser}_DENEGADA`;
    const lastTime = recentWlDecisionsSet.get(userLockKey);
    // 🛡️ Ventana anti-duplicado en memoria: 15 segundos
    if (lastTime && (Date.now() - lastTime) < 15 * 1000) {
        console.log(`🛡️ [ANTI-DUPLICADO MEMORIA] Denegado para ${userMention} ya fue enviado hace ${Math.round((Date.now() - lastTime)/1000)}s. Ignorando evento simultáneo.`);
        return { success: true, duplicateBlocked: true };
    }
    recentWlDecisionsSet.set(userLockKey, Date.now());

    // 🛡️ Filtro de seguridad en canal: evitar duplicados en los últimos 15 segundos
    try {
        const recentMessages = await targetChannel.messages.fetch({ limit: 10 }).catch(() => null);
        if (recentMessages && recentMessages.size > 0) {
            const isDuplicateInChannel = recentMessages.some(m => {
                if (m.author.id !== client.user.id) return false;
                if (Date.now() - m.createdTimestamp > 15 * 1000) return false;
                const fullMsgText = `${m.content || ''} ${m.embeds?.[0]?.description || ''} ${m.embeds?.[0]?.title || ''}`;
                if (rawUserId && fullMsgText.includes(rawUserId)) return true;
                const normMsgUser = normalizeUserKey(fullMsgText);
                return (normUser !== 'unknown_user' && normMsgUser.includes(normUser.replace(/^(id_|name_)/, ''))) || fullMsgText.includes(userMention);
            });
            if (isDuplicateInChannel) {
                console.log(`🛡️ [CANAL DENEGADOS] Aviso para ${userMention} ya existe simultáneo en #${targetChannel.name}. Envío duplicado evitado.`);
                return { success: true, duplicateBlocked: true };
            }
        }
    } catch (e) { }

    const imgPngPath = path.join(__dirname, 'assets', 'denegado.png');
    const imgGifPath = path.join(__dirname, 'assets', 'denegado.gif');
    const logoPath = getLogoPath();
    const files = [];

    if (fs.existsSync(logoPath)) {
        files.push(new AttachmentBuilder(logoPath, { name: 'logo.png' }));
    }

    const canalNormativas = `<#${botConfig.CHANNEL_NORMATIVAS_ID || '1517530848658849996'}>`;
    const canalTickets = `<#${botConfig.CHANNEL_TICKETS_ID || '1518087100275097671'}>`;

    const embedDenegado = new EmbedBuilder()
        .setColor(0xE74C3C) // Rojo carmesí
        .setAuthor({
            name: 'SISTEMA DE WHITELIST | VALLECAS RP',
            iconURL: fs.existsSync(logoPath) ? 'attachment://logo.png' : client.user.displayAvatarURL()
        })
        .setThumbnail('attachment://logo.png')
        .setTitle('❌ ¡WHITELIST DENEGADA!')
        .setDescription(
            `\u200B\n` +
            `⚠️ Hola **${userMention}**, lamentamos informarte que tu solicitud de Whitelist ha sido denegada por el equipo de Staff de **VALLECAS RP** \uD83C\uDDEA\uD83C\uDDF8.\n\n` +
            (reason && String(reason).trim()
                ? `📋 **| Motivo de la Denegación:**\n> ${String(reason).trim().replace(/\r?\n/g, '\n> ')}\n\n`
                : '') +
            `📖 Te recomendamos corregir lo indicado y repasar los conceptos de rol y la normativa antes de volver a postularte.\n\n` +
            `📝 **| Puedes repasar la normativa en,**\n` +
            `> ${canalNormativas} ❗\n\n` +
            `\uD83C\uDDEA\uD83C\uDDF8 **| VALLECAS RP • Sistema de Whitelist |** \uD83C\uDDEA\uD83C\uDDF8\n\n` +
            `👤 **Solicitante:** ${userMention}\n` +
            `🛡️ **Decidido Por:** ${staffName}`
        )
        .setFooter({
            text: 'VALLECAS RP • Sistema de Whitelist',
            iconURL: fs.existsSync(logoPath) ? 'attachment://logo.png' : client.user.displayAvatarURL()
        })
        .setTimestamp();

    if (fs.existsSync(imgPngPath)) {
        const attachment = new AttachmentBuilder(imgPngPath, { name: 'denegado.png' });
        embedDenegado.setImage('attachment://denegado.png');
        files.push(attachment);
    } else if (fs.existsSync(imgGifPath)) {
        const attachment = new AttachmentBuilder(imgGifPath, { name: 'denegado.gif' });
        embedDenegado.setImage('attachment://denegado.gif');
        files.push(attachment);
    }

    const sentMsg = await targetChannel.send({
        content: `# ⚠️ ¡Atención ${userMention}!\n# Tu solicitud ha sido denegada.`,
        embeds: [embedDenegado],
        files: files
    });

    console.log(`[WL DENEGADA] Notificación enviada para ${userMention}`);
    return { success: true, channelId: targetChannelId, messageId: sentMsg.id };
}

async function sendStreamerNotification({ userMention, streamUrl, streamTitle, platform = 'Twitch', avatarUrl = null, guildId = null }) {
    const v = guildManager.resolveGuildVisuals(guildId, 'directos');
    const cfg = v.config;
    const targetChannelId = cfg.CHANNEL_STREAMERS_ID;
    if (!targetChannelId) return null;

    const targetChannel = await client.channels.fetch(targetChannelId).catch(err => {
        console.error(`❌ [ERROR FETCH CANAL STREAMERS] No se pudo obtener el canal con ID ${targetChannelId}:`, err.message);
        return null;
    });

    if (!targetChannel) {
        console.error(`❌ [ERROR CANAL] No se encontró el canal de streamers (${targetChannelId}).`);
        return null;
    }

    const baseDir = v.assetsDir || path.join(__dirname, 'assets');
    const findPlatformBanner = (stems) => {
        const exts = ['.png', '.jpg', '.jpeg', '.webp', '.gif'];
        for (const st of stems) {
            for (const ext of exts) {
                const candidate = path.join(baseDir, st + ext);
                if (fs.existsSync(candidate)) return { fullPath: candidate, name: st + ext };
            }
        }
        return null;
    };
    const imgKickFile = findPlatformBanner(['kick', 'directo_kick', 'banner_kick']);
    const imgTiktokFile = findPlatformBanner(['tiktok', 'directo_tiktok', 'banner_tiktok']);
    const imgTwitchFile = findPlatformBanner(['stream', 'twitch', 'directo_twitch', 'banner_twitch']);
    const imgDirectoFile = findPlatformBanner(['directo', 'panel_directos']);
    const files = v.files.filter(f => f.name.toLowerCase().startsWith('logo'));

    const normPlatform = (platform || 'Twitch').toLowerCase();
    const isKick = normPlatform.includes('kick') || (streamUrl && streamUrl.includes('kick.com'));
    const isTikTok = !isKick && (normPlatform.includes('tiktok') || (streamUrl && streamUrl.includes('tiktok.com')));
    const isTwitch = !isKick && !isTikTok;

    let streamBannerUrl = null;
    if (isKick && imgKickFile) {
        files.push(new AttachmentBuilder(imgKickFile.fullPath, { name: imgKickFile.name }));
        streamBannerUrl = `attachment://${imgKickFile.name}`;
    } else if (isTikTok && imgTiktokFile) {
        files.push(new AttachmentBuilder(imgTiktokFile.fullPath, { name: imgTiktokFile.name }));
        streamBannerUrl = `attachment://${imgTiktokFile.name}`;
    } else if (isTwitch && imgTwitchFile) {
        files.push(new AttachmentBuilder(imgTwitchFile.fullPath, { name: imgTwitchFile.name }));
        streamBannerUrl = `attachment://${imgTwitchFile.name}`;
    } else if (imgDirectoFile) {
        files.push(new AttachmentBuilder(imgDirectoFile.fullPath, { name: imgDirectoFile.name }));
        streamBannerUrl = `attachment://${imgDirectoFile.name}`;
    } else if (v.bannerUrl) {
        const extraBanner = v.files.find(f => !f.name.toLowerCase().startsWith('logo'));
        if (extraBanner) files.push(extraBanner);
        streamBannerUrl = v.bannerUrl;
    }

    const platformColor = isKick ? 0x53FC18 : (isTikTok ? 0xFE2C55 : 0x9146FF);
    const platformEmoji = isKick ? '🟢' : (isTikTok ? '🌸' : '🟣');
    const platformName = isKick ? 'Kick' : (isTikTok ? 'TikTok LIVE' : 'Twitch');
    const platformButtonLabel = isKick ? '🟢 Ver Directo en Kick' : (isTikTok ? '🌸 Ver TikTok LIVE' : '🟣 Ver Directo en Twitch');
    const notificationHeadline = isKick
        ? `# 🟢 ¡${userMention} ESTÁ EN DIRECTO EN KICK!\n# ¡Entra a apoyar el stream en ${v.name}!`
        : (isTikTok
            ? `# 🌸 ¡${userMention} ESTÁ EN DIRECTO EN TIKTOK!\n# ¡Entra al LIVE y apoya el stream en ${v.name}!`
            : `# 🟣 ¡${userMention} ESTÁ EN DIRECTO EN TWITCH!\n# ¡Entra a apoyar el stream en ${v.name}!`);

    const cleanTitle = streamTitle && streamTitle.trim() ? streamTitle.trim() : `Roleplay en vivo en ${v.name} 🇪🇸 (${platformName})`;
    const validStreamUrl = streamUrl.startsWith('http') ? streamUrl : `https://${streamUrl}`;
    const canalGeneral = cfg.CHANNEL_GENERAL_ID ? `<#${cfg.CHANNEL_GENERAL_ID}>` : '`#general`';

    const embedStream = new EmbedBuilder()
        .setColor(platformColor)
        .setAuthor({
            name: `SISTEMA DE DIRECTOS | ${v.name} 🇪🇸 • ${platformName}`,
            iconURL: v.logoUrl
        })
        .setThumbnail(avatarUrl || v.logoUrl)
        .setTitle(`${platformEmoji} ¡CREADOR EN DIRECTO EN ${platformName.toUpperCase()}!`)
        .setDescription(
            `\u200B\n` +
            `✨ ¡El creador de contenido **${userMention}** acaba de iniciar transmisión en vivo en **${v.name}** 🇪🇸!\n\n` +
            `🎮 **Título de la Transmisión:**\n` +
            `> 💬 *"${cleanTitle}"*\n\n` +
            `📺 **Plataforma:** \`${platformName}\`\n` +
            `🏙️ **Servidor:** **${v.name}** 🇪🇸\n\n` +
            `🔗 **| Entra al directo a dejar tu apoyo y follow:**\n` +
            `> ${validStreamUrl} ❗\n\n` +
            `🌍 **| Comenta el directo en la comunidad:**\n` +
            `> ${canalGeneral} ❗\n\n` +
            `🇪🇸 **| ¡Disfruta del mejor Roleplay en ${v.name}! |** 🇪🇸\n\n` +
            `👤 **Streamer:** ${userMention}\n` +
            `🌍 **Notificacion:** @everyone`
        )
        .setFooter({
            text: `${v.name} • Creadores de Contenido Oficiales (${platformName})`,
            iconURL: v.logoUrl
        })
        .setTimestamp();

    if (streamBannerUrl) {
        embedStream.setImage(streamBannerUrl);
    }

    const rowButtons = [
        new ButtonBuilder()
            .setLabel(platformButtonLabel)
            .setStyle(ButtonStyle.Link)
            .setURL(validStreamUrl)
    ];
    if (cfg.FIVEM_CFX_CODE) {
        rowButtons.push(
            new ButtonBuilder()
                .setLabel(`🚀 Conectar a ${v.name}`)
                .setStyle(ButtonStyle.Link)
                .setURL(`https://cfx.re/join/${cfg.FIVEM_CFX_CODE}`)
        );
    }
    const row = new ActionRowBuilder().addComponents(...rowButtons);

    try {
        const sentMsg = await targetChannel.send({
            content: notificationHeadline,
            embeds: [embedStream],
            components: [row],
            files: files
        });

        // Enviar mención @everyone y auto-eliminarla a los 3 segundos
        targetChannel.send('@everyone')
            .then(pingMsg => setTimeout(() => pingMsg.delete().catch(() => { }), 3000))
            .catch(e => console.error('Error enviando ping @everyone temporal:', e.message));

        console.log(`[DIRECTO NOTIFICADO] Stream en ${platformName} publicado para ${userMention} en canal #${targetChannel.name} (${targetChannelId})`);
        return { success: true, channelId: targetChannelId, messageId: sentMsg.id };
    } catch (sendErr) {
        console.error(`❌ [ERROR PERMISOS EN CANAL DIRECTOS #${targetChannel.name}]:`, sendErr.message);
        if (sendErr.code === 50013) {
            console.error(`⚠️ El bot carece de permisos de "Enviar Mensajes", "Insertar Enlaces" o "Adjuntar Archivos" en el canal #${targetChannel.name} (${targetChannelId}). Revisa los permisos de rol del bot en Discord.`);
        }
        return { success: false, error: sendErr.message };
    }
}

// ==========================================
// CONSTRUCTORES: SISTEMA DE BIENVENIDAS OFICIALES (VALLECAS RP)
// ==========================================
function resolveRealTicketsChannelId(guild, cfg) {
    const CUPULA_ID = '1517530849334136844';
    const DEFAULT_VALLECAS_TICKETS_ID = '1518087100275097671';
    const isPrimary = !guild || guildManager.isPrimaryGuild(guild.id);
    const rawId = String(cfg?.CHANNEL_TICKETS_ID || '').trim();
    const rawCh = rawId && guild?.channels?.cache?.get(rawId);
    const isBadCupula = rawId === CUPULA_ID || (rawCh && /cupula|c[uú]pula/i.test(rawCh.name || ''));
    if (rawId && !isBadCupula) return rawId;
    let resolved = '';
    if (isPrimary && (!guild || guild.channels?.cache?.has(DEFAULT_VALLECAS_TICKETS_ID))) {
        resolved = DEFAULT_VALLECAS_TICKETS_ID;
    }
    if (!resolved && guild?.channels?.cache) {
        const found = guild.channels.cache.find(c => c.isTextBased?.() && !c.isThread?.() && /ticket|soporte/i.test(c.name || '') && !/log|panel|cupula|c[uú]pula|staff|espera|cerrado/i.test(c.name || ''));
        if (found) resolved = found.id;
    }
    if (!resolved && isPrimary) resolved = DEFAULT_VALLECAS_TICKETS_ID;
    if (resolved && isBadCupula && guild?.id) {
        guildManager.setGuildConfigKey(guild.id, 'CHANNEL_TICKETS_ID', resolved).catch(() => {});
    }
    return resolved;
}

function buildWelcomeEmbed(member, guild) {
    const v = guildManager.resolveGuildVisuals(guild?.id, 'bienvenida');
    const cfg = v.config;
    const files = [...v.files];

    const user = member.user || member;
    const memberCount = guild?.memberCount || 0;
    const accountCreatedTimestamp = Math.floor(user.createdTimestamp / 1000);

    const canalNormativas = cfg.CHANNEL_NORMATIVAS_ID ? `<#${cfg.CHANNEL_NORMATIVAS_ID}>` : '`#normativas`';
    const canalSolicitudes = cfg.CHANNEL_SOLICITUDES_ID ? `<#${cfg.CHANNEL_SOLICITUDES_ID}>` : '';
    const realTicketsId = resolveRealTicketsChannelId(guild, cfg);
    const canalTickets = realTicketsId ? `<#${realTicketsId}>` : '`#tickets`';
    const canalGeneral = cfg.CHANNEL_GENERAL_ID ? `<#${cfg.CHANNEL_GENERAL_ID}>` : '`#general`';

    const wlBlock = (v.isPrimary || canalSolicitudes)
        ? `📋 **| Puedes realizar tu Whitelist en,**\n> ${canalSolicitudes || '`#solicitudes`'} ❗\n\n`
        : '';

    const welcomeEmbed = new EmbedBuilder()
        .setColor(v.color)
        .setAuthor({
            name: `BIENVENIDA OFICIAL | ${v.name}`,
            iconURL: v.logoUrl
        })
        .setTitle(`🎉 ¡BIENVENID@ A LA COMUNIDAD DE ${v.name}!`)
        .setThumbnail(v.logoUrl)
        .setDescription(
            `\u200B\n` +
            `➥ 𝗘𝘀𝗽𝗲𝗿𝗮𝗺𝗼𝘀 𝗾𝘂𝗲 𝗱𝗶𝘀𝗳𝗿𝘂𝘁𝗲𝘀 𝗱𝗲 𝗻𝘂𝗲𝘀𝘁𝗿𝗮 𝗰𝗼𝗺𝘂𝗻𝗶𝗱𝗮𝗱, 𝘁𝗼𝗱𝗼 𝗹𝗼 𝗾𝘂𝗲 𝗻𝗲𝗰𝗲𝘀𝗶𝘁𝗲𝘀 𝘀𝗮𝗯𝗲𝗿 𝗹𝗼 𝘁𝗲𝗻𝗱𝗿𝗮́𝘀 𝗲𝗻 𝗹𝗼𝘀 𝗿𝗲𝘀𝗽𝗲𝗰𝘁𝗶𝘃𝗼𝘀 𝗰𝗮𝗻𝗮𝗹𝗲𝘀 𝗰𝗼𝗿𝗿𝗲𝘀𝗽𝗼𝗻𝗱𝗶𝗲𝗻𝘁𝗲𝘀 ❗\n\n` +
            `👤 **Usuario:** <@${user.id}>\n` +
            `👥 **Miembro Nº:** \`#${memberCount}\` ciudadanos\n` +
            `📅 **Cuenta Creada:** <t:${accountCreatedTimestamp}:R>\n\n\n` +
            `📝 **| Puedes consultar nuestras,**\n` +
            `> ${canalNormativas} ❗\n\n` +
            wlBlock +
            `📁 **| Si tienes alguna duda abre,**\n` +
            `> ${canalTickets} ❗\n\n` +
            `🌍 **| Disfruta y diviértete en,**\n` +
            `> ${canalGeneral} ❗\n\n\n` +
            `🇪🇸 **| ¡Disfruta de ${v.name}! |** 🇪🇸\n`
        )
        .setFooter({
            text: `${v.name} • Sistema de Bienvenidas`,
            iconURL: v.logoUrl
        })
        .setTimestamp();

    if (v.bannerUrl) {
        welcomeEmbed.setImage(v.bannerUrl);
    }

    return { welcomeEmbed, files };
}

async function sendWelcomeMessage(member) {
    try {
        const memberId = member.id || member.user?.id;
        if (!memberId) return;

        // Evitar duplicar bienvenidas del mismo usuario en los últimos 10 minutos
        const lastWelcome = welcomedMembersSet.get(memberId);
        if (lastWelcome && (Date.now() - lastWelcome) < 10 * 60 * 1000) {
            console.log(`ℹ️ [BIENVENIDAS] Bienvenida para ${member.user?.tag || memberId} ignorada por ser duplicada reciente.`);
            return;
        }
        welcomedMembersSet.set(memberId, Date.now());

        const guild = member.guild;
        const guildCfg = guildManager.getGuildConfig(guild?.id);
        const targetChannelId = guildCfg.CHANNEL_BIENVENIDAS_ID;
        if (!targetChannelId) return;

        const targetChannel = guild.channels.cache.get(targetChannelId) ||
            await client.channels.fetch(targetChannelId).catch(() => null);

        if (!targetChannel) {
            console.error(`⚠️ [BIENVENIDAS] No se encontró el canal de bienvenidas (${targetChannelId}).`);
            return;
        }

        const { welcomeEmbed, files } = buildWelcomeEmbed(member, guild);

        await targetChannel.send({
            content: `❗ **Bienvenid@,** <@${member.id}> ❗`,
            embeds: [welcomeEmbed],
            files: files
        });

        console.log(`✨ [BIENVENIDA] Notificación de bienvenida enviada para ${member.user?.tag || member.id} en #${targetChannel.name}`);
    } catch (err) {
        console.error('❌ [BIENVENIDAS] Error al enviar mensaje de bienvenida:', err);
    }
}

async function syncExistingWelcomeMessages() {
    try {
        for (const guild of client.guilds.cache.values()) {
            const guildCfg = guildManager.getGuildConfig(guild.id) || {};
            const chId = guildCfg.CHANNEL_BIENVENIDAS_ID;
            if (!chId) continue;

            const ch = guild.channels.cache.get(chId) || await client.channels.fetch(chId).catch(() => null);
            if (!ch || !ch.isTextBased()) continue;

            const v = guildManager.resolveGuildVisuals(guild.id, 'bienvenida');
            const newAuthorName = `BIENVENIDA OFICIAL | ${v.name}`;
            const newTitle = `🎉 ¡BIENVENID@ A LA COMUNIDAD DE ${v.name}!`;

            let lastId = null;
            let editedCount = 0;
            // Revisar hasta las últimas 200 bienvenidas del canal (2 lotes de 100)
            for (let batch = 0; batch < 2; batch++) {
                const fetchOpts = { limit: 100 };
                if (lastId) fetchOpts.before = lastId;
                const msgs = await ch.messages.fetch(fetchOpts).catch(() => null);
                if (!msgs || msgs.size === 0) break;
                lastId = msgs.last()?.id || null;

                for (const msg of msgs.values()) {
                    if (msg.author?.id !== client.user?.id || !msg.editable) continue;
                    const oldEmb = msg.embeds?.[0];
                    if (!oldEmb) continue;
                    const curAuthor = String(oldEmb.author?.name || '');
                    const curTitle = String(oldEmb.title || '');
                    const isWelcomeEmbed = curAuthor.startsWith('¡TE DAMOS LA BIENVENIDA A')
                        || (curAuthor === newAuthorName && curTitle !== newTitle);
                    if (!isWelcomeEmbed) continue;

                    const updated = EmbedBuilder.from(oldEmb)
                        .setAuthor({
                            name: newAuthorName,
                            ...(oldEmb.author?.iconURL ? { iconURL: oldEmb.author.iconURL } : {})
                        })
                        .setTitle(newTitle);

                    await msg.edit({ embeds: [updated] }).catch(() => {});
                    editedCount++;
                    await new Promise(r => setTimeout(r, 450));
                }
                if (msgs.size < 100) break;
            }
            if (editedCount > 0) {
                guildManager.logGuild(guild, '✨', `Actualizado el título en ${editedCount} bienvenida(s) anteriores en #${ch.name}`);
            }
        }
    } catch (err) {
        console.error('⚠️ [BIENVENIDAS] Error sincronizando bienvenidas anteriores:', err.message);
    }
}

// ==========================================
// CONSTRUCTORES: SISTEMA DE VALORACIÓN DE STAFF (MODO CONTENEDOR)
// ==========================================
function buildStaffTopRankingEmbed(guildId = null) {
    const ratingsData = getStaffRatingsData(guildId);
    const stats = ratingsData.stats || {};
    const validStaffList = ratingsData.staffList || [];

    const staffList = validStaffList
        .map(id => {
            const s = stats[id] || { staffTag: 'Staff', totalRatings: 0, sumRatings: 0, average: 0 };
            return { id, ...s };
        })
        .filter(s => (s.totalRatings || 0) > 0);

    staffList.sort((a, b) => (b.average - a.average) || (b.totalRatings - a.totalRatings));

    const v = guildManager.resolveGuildVisuals(guildId, 'tops');
    const files = [...v.files];
    const targetGuild = guildId ? client.guilds.cache.get(guildId) : client.guilds.cache.first();

    let desc = '';
    if (staffList.length === 0) {
        desc = `\u200B\n📭 *Todavía no hay miembros del Staff con valoraciones registradas.*`;
    } else {
        desc = `\u200B\n`;
        staffList.slice(0, 25).forEach((s, idx) => {
            const medal = idx === 0 ? '🥇' : (idx === 1 ? '🥈' : (idx === 2 ? '🥉' : `\`#${idx + 1}\``));
            const member = targetGuild?.members?.cache?.get(s.id);
            const userMentionOrName = member ? `<@${s.id}>` : (s.staffTag && s.staffTag !== 'Staff' ? `**@${s.staffTag}**` : `<@${s.id}>`);
            const ratingDisplay = `**${s.average}/10** ⭐`;
            const votesDisplay = `\`${s.totalRatings}\` ${s.totalRatings === 1 ? 'voto recibido' : 'votos recibidos'}`;
            desc += `${medal} ${userMentionOrName} • ${ratingDisplay}\n\n` +
                `> 💬 **Reseñas:** ${votesDisplay}\n\n` +
                `────────────────────────────\n\n`;
        });
        desc = desc.replace(/\n\n────────[^\n]*\n\n$/, '');
    }

    const topEmbed = new EmbedBuilder().setColor(v.color)
        .setAuthor({
            name: `RANKING DE ATENCIÓN DE STAFF • ${v.name}`,
            iconURL: v.logoUrl
        })
        .setThumbnail(v.logoUrl)
        .setTitle('🏆 Top Miembros del Equipo con Mejor Calificación')
        .setDescription(desc)
        .setFooter({ text: `${v.name} • Actualizado automáticamente en tiempo real` })
        .setTimestamp();

    if (v.bannerUrl) {
        topEmbed.setImage(v.bannerUrl);
    }

    return { topEmbed, files };
}

async function updateStaffTopRankingPanel(guildId = null) {
    try {
        const cfg = guildManager.getGuildConfig(guildId);
        let targetMessage = null;

        // 1. Intentar por canal y mensaje guardados EXCLUSIVAMENTE de este servidor
        if (cfg.CHANNEL_VALORACION_PANEL_ID) {
            const channel = await client.channels.fetch(cfg.CHANNEL_VALORACION_PANEL_ID).catch(() => null);
            if (channel && (!guildId || channel.guild?.id === guildId)) {
                if (cfg.MESSAGE_TOP_STAFF_ID) {
                    targetMessage = await channel.messages.fetch(cfg.MESSAGE_TOP_STAFF_ID).catch(() => null);
                }
                if (!targetMessage) {
                    const fetched = await channel.messages.fetch({ limit: 30 }).catch(() => null);
                    if (fetched) {
                        targetMessage = fetched.find(m =>
                            m.author.id === client.user.id &&
                            m.embeds.some(e =>
                                (e.title && e.title.includes('Top Miembros del Equipo')) ||
                                (e.author?.name && e.author.name.includes('RANKING DE ATENCIÓN DE STAFF'))
                            )
                        );
                        if (targetMessage) {
                            await updateConfig('MESSAGE_TOP_STAFF_ID', targetMessage.id, guildId);
                        }
                    }
                }
            }
        }

        if (!targetMessage) return false;

        const { topEmbed, files } = buildStaffTopRankingEmbed(guildId);
        await targetMessage.edit({ embeds: [topEmbed], files }).catch(() => { });
        console.log(`🏆 [RANKING AUTO-SYNC] Mensaje de Top Staff (${targetMessage.id}) editado y sincronizado con éxito.`);
        return true;
    } catch (e) {
        console.error('Error al actualizar panel de top staff:', e);
        return false;
    }
}

function buildStaffRatingPanelEmbed(guildId = null) {
    const v = guildManager.resolveGuildVisuals(guildId, 'valoraciones');
    const cfg = v.config;
    const canalPublicacion = cfg.CHANNEL_VALORACIONES_ID ? `<#${cfg.CHANNEL_VALORACIONES_ID}>` : '`No configurado`';

    const embed = new EmbedBuilder()
        .setColor(v.color)
        .setAuthor({
            name: `SISTEMA DE VALORACIONES • ${v.name}`,
            iconURL: v.logoUrl
        })
        .setThumbnail(v.logoUrl)
        .setTitle('⭐ ¿CÓMO FUE TU EXPERIENCIA CON EL EQUIPO DE STAFF?')
        .setDescription(
            `\u200B\n` +
            `¡Bienvenido al sistema oficial de **Calidad y Atención al Usuario** de **${v.name}**!\n\n` +
            `Tu opinión es fundamental para seguir mejorando nuestro servidor. Si has recibido atención en soporte, tickets, reportes o dudas, puedes valorar la labor del Staff que te atendió.\n\n` +
            `📋 **¿Cómo valorar a un Staff?**\n` +
            `> 1️⃣ Haz clic en el botón **"⭐ Valorar a un Staff"** aquí abajo.\n` +
            `> 2️⃣ Elige al **Staff** en el menú desplegable con su nombre y foto.\n` +
            `> 3️⃣ Asigna tu puntuación del **1 al 10**.\n` +
            `> 4️⃣ Cuéntanos tu experiencia o comentario sobre la atención recibida.\n\n` +
            `📢 **Canal de publicación de valoraciones:**\n` +
            `> Las valoraciones se enviarán automáticamente a ${canalPublicacion} ❗\n\n` +
            `🇪🇸 **¡Gracias por ayudar a ${v.name}!** 🇪🇸`
        )
        .setFooter({
            text: `${v.name} • Departamento de Calidad y Atención al Usuario`,
            iconURL: v.logoUrl
        })
        .setTimestamp();

    if (v.bannerUrl) {
        embed.setImage(v.bannerUrl);
    }

    return embed;
}

function buildStaffRatingPanelRow() {
    return new ActionRowBuilder().addComponents(
        new ButtonBuilder()
            .setCustomId('btn_abrir_valoracion_staff')
            .setLabel('⭐ Valorar a un Staff')
            .setStyle(ButtonStyle.Secondary)
            .setEmoji('📝')
    );
}

function buildStaffRatingCardEmbed({ userMention, userAvatar, staffMention, staffName, rating, comment, average, totalRatings, guildId = null }) {
    const numRating = Number(rating);
    const fullStars = Math.min(Math.max(Math.round(numRating / 2), 1), 5);
    const starString = '⭐'.repeat(fullStars) + '☆'.repeat(5 - fullStars);

    // Color del contenedor según la nota
    let embedColor = 0x2ECC71; // Verde (8-10 Excelente)
    let badgeText = '🟢 ATENCIÓN DESTACADA';
    if (numRating < 5) {
        embedColor = 0xE74C3C; // Rojo (< 5 Negativa)
        badgeText = '🔴 ATENCIÓN A REVISAR';
    } else if (numRating < 8) {
        embedColor = 0xF1C40F; // Amarillo (5-7 Aceptable)
        badgeText = '🟡 ATENCIÓN CORRECTA';
    }

    const v = guildManager.resolveGuildVisuals(guildId, 'valoracion_card');
    const files = [...v.files];

    const embed = new EmbedBuilder()
        .setColor(embedColor)
        .setAuthor({
            name: `SISTEMA DE VALORACIONES | ${v.name}`,
            iconURL: v.logoUrl
        })
        .setThumbnail(v.logoUrl)
        .setTitle(badgeText)
        .setDescription(
            `\u200B\n` +
            `✨ ¡Se ha registrado una nueva valoración para el Staff ${staffMention}!\n\n` +
            `👤 **Usuario que Valora:**\n` +
            `> ${userMention} ❗\n\n` +
            `🛡️ **Miembro del Staff Evaluado:**\n` +
            `> ${staffMention} ❗\n\n` +
            `📊 **| Puntuación Otorgada:**\n` +
            `> \`${numRating}/10\` (${starString})\n\n` +
            `💬 **| Opinión y Experiencia del Usuario:**\n` +
            `> *"${comment}"*\n\n` +
            `📈 **| Estadísticas Acumuladas del Staff:**\n` +
            `> ⭐ **Promedio General:** \`${average || numRating}/10\` • 📋 **Total:** \`${totalRatings || 1}\` valoraciones\n\n` +
            `🇪🇸 **¡Gracias por ayudar a ${v.name}!** 🇪🇸`
        )
        .setFooter({
            text: `${v.name} • Opiniones y Soporte`,
            iconURL: v.logoUrl
        })
        .setTimestamp();

    if (v.bannerUrl) {
        embed.setImage(v.bannerUrl);
    }

    return { embed, files };
}

// ==========================================
// SISTEMA DE PLANTILLAS DE POSTULACIONES (MULTI-SERVIDOR 100% AISLADO)
// ==========================================
const PLANTILLAS_FILE = path.join(__dirname, 'plantillas.json');
const lastGeneratedPlantillaByStaff = new Map(); // `${guildId}:${staffId}` -> { key, nombre, emoji, contenido, timestamp }
const guildPlantillasCache = new Map(); // guildId -> { plantillas: { [key]: { nombre, emoji, descripcion, contenido } } }

const guildPlantillaSchema = new mongoose.Schema({
    key: { type: String, required: true, unique: true },
    nombre: { type: String, required: true },
    emoji: { type: String, default: '📋' },
    descripcion: { type: String, default: '' },
    contenido: { type: String, required: true },
    order: { type: Number, default: 0 }
}, { timestamps: true });

function readPrimaryPlantillasFile() {
    if (fs.existsSync(PLANTILLAS_FILE)) {
        try {
            return JSON.parse(fs.readFileSync(PLANTILLAS_FILE, 'utf8'));
        } catch (e) {
            console.error('Error al leer plantillas.json:', e);
        }
    }
    return { plantillas: {} };
}

function readGuildLocalPlantillasFile(guildId) {
    if (!guildId || guildManager.isPrimaryGuild(guildId)) return null;
    try {
        const cfg = guildManager.getGuildConfig(guildId);
        const dir = guildManager.findGuildAssetsDir(guildId, cfg);
        if (dir) {
            const fp = path.join(dir, 'plantillas.json');
            if (fs.existsSync(fp)) {
                const parsed = JSON.parse(fs.readFileSync(fp, 'utf8'));
                if (parsed && parsed.plantillas && Object.keys(parsed.plantillas).length > 0) {
                    return parsed;
                }
            }
        }
    } catch (e) {
        console.error(`⚠️ [PLANTILLAS] Error leyendo plantillas.json del servidor ${guildId}:`, e.message);
    }
    return null;
}

function adaptPlantillaTextForGuild(rawText, serverName) {
    if (!rawText || !serverName) return rawText || '';
    const compactName = serverName.replace(/\s+/g, '');
    return String(rawText)
        .replace(/VALLECAS\s*RP/g, serverName.toUpperCase())
        .replace(/Vallecas\s*RP/gi, serverName)
        .replace(/VallecasRP/gi, compactName);
}

async function syncGuildPlantillasFromMongo(guildId) {
    if (!guildId || guildManager.isPrimaryGuild(guildId)) return;
    if (mongoose.connection.readyState !== 1) return;
    try {
        const Model = guildManager.getGuildModel(guildId, 'GuildPlantilla', guildPlantillaSchema);
        let docs = await Model.find({}).sort({ order: 1, createdAt: 1 }).lean();

        // Si existe assets/<Servidor>/plantillas.json, asegurar que sus plantillas estén sincronizadas en su DB
        const localSeed = readGuildLocalPlantillasFile(guildId);
        if (localSeed && localSeed.plantillas && (docs.length === 0 || localSeed.syncOnBoot)) {
            const seedKeys = Object.keys(localSeed.plantillas);
            let idx = 0;
            for (const [k, p] of Object.entries(localSeed.plantillas)) {
                if (!p || !p.contenido) continue;
                await Model.findOneAndUpdate(
                    { key: k },
                    {
                        key: k,
                        nombre: p.nombre || k,
                        emoji: p.emoji || '📋',
                        descripcion: p.descripcion || '',
                        contenido: p.contenido,
                        order: typeof p.order === 'number' ? p.order : idx
                    },
                    { upsert: true }
                ).catch(() => {});
                idx++;
            }
            if (localSeed.syncOnBoot && seedKeys.length > 0) {
                await Model.deleteMany({ key: { $nin: seedKeys } }).catch(() => {});
            }
            docs = await Model.find({}).sort({ order: 1, createdAt: 1 }).lean();
        }

        if (docs.length > 0) {
            const mapObj = {};
            for (const d of docs) {
                mapObj[d.key] = {
                    nombre: d.nombre,
                    emoji: d.emoji || '📋',
                    descripcion: d.descripcion || '',
                    contenido: d.contenido
                };
            }
            guildPlantillasCache.set(String(guildId), { plantillas: mapObj });
        } else if (localSeed) {
            guildPlantillasCache.set(String(guildId), localSeed);
        }
    } catch (e) {
        console.error(`⚠️ [PLANTILLAS] Error sincronizando plantillas de ${guildId}:`, e.message);
    }
}

async function syncAllGuildPlantillasFromMongo() {
    for (const guild of client.guilds.cache.values()) {
        if (guildManager.isPrimaryGuild(guild.id)) continue;
        await syncGuildPlantillasFromMongo(guild.id);
    }
}

function getPlantillasData(guildId = null) {
    // Servidor principal (Vallecas RP): intacto 100%
    if (!guildId || guildManager.isPrimaryGuild(guildId)) {
        return readPrimaryPlantillasFile();
    }

    const gKey = String(guildId);
    if (guildPlantillasCache.has(gKey)) {
        const cached = guildPlantillasCache.get(gKey);
        if (cached && cached.plantillas && Object.keys(cached.plantillas).length > 0) {
            return cached;
        }
    }

    // Respaldo 1: archivo dedicado assets/<Servidor>/plantillas.json
    const localGuildFile = readGuildLocalPlantillasFile(gKey);
    if (localGuildFile) {
        guildPlantillasCache.set(gKey, localGuildFile);
        return localGuildFile;
    }

    // Respaldo 2: adaptar automáticamente las plantillas base al nombre de ESTE servidor (nunca mostrar Vallecas RP)
    const v = guildManager.resolveGuildVisuals(gKey);
    const serverName = v.name || 'MI SERVIDOR RP';
    const base = readPrimaryPlantillasFile();
    const adapted = {};
    for (const [k, p] of Object.entries(base.plantillas || {})) {
        adapted[k] = {
            ...p,
            descripcion: adaptPlantillaTextForGuild(p.descripcion || '', serverName),
            contenido: adaptPlantillaTextForGuild(p.contenido || '', serverName)
        };
    }
    return { plantillas: adapted };
}

function buildPlantillasPanelEmbed(guildId = null) {
    const v = guildManager.resolveGuildVisuals(guildId, 'plantillas');
    const data = getPlantillasData(guildId);
    const entries = Object.values(data.plantillas || {});

    const listLines = entries.length > 0
        ? entries.map(p => `> ${p.emoji || '📋'} **${p.nombre}**${p.descripcion ? ` *(${p.descripcion})*` : ''}`).join('\n')
        : '> 📋 *Aún no hay plantillas configuradas (`!addplantilla`).*';

    const embed = new EmbedBuilder()
        .setColor(v.color)
        .setAuthor({
            name: `CENTRO DE POSTULACIONES • ${v.name}`,
            iconURL: v.logoUrl
        })
        .setThumbnail(v.logoUrl)
        .setTitle('📋 SISTEMA DE PLANTILLAS DE POSTULACIÓN')
        .setDescription(
            `\u200B\n` +
            `¡Bienvenido al panel informativo del **Sistema Oficial de Plantillas** de **${v.name}**!\n\n` +
            `Aquí el equipo de Staff puede consultar qué plantillas hay activas y revisar su contenido antes de enviarlas directamente dentro de cualquier ticket.\n\n` +
            `📌 **Plantillas Disponibles en el Sistema:**\n` +
            `${listLines}\n\n` +
            `⚡ **¿Cómo enviar una plantilla a un ticket?**\n` +
            `> 1️⃣ Entra directamente al **ticket** del usuario.\n` +
            `> 2️⃣ Escribe el comando \`!plantillas\` *(el bot borrará tu mensaje automáticamente)*.\n` +
            `> 3️⃣ Selecciona la plantilla en el menú desplegable: el bot limpiará el selector y enviará la plantilla **mencionando al usuario** al instante.\n\n` +
            `👁️ **¿Quieres verificar qué contiene una plantilla antes de enviarla?**\n` +
            `> Pulsa el botón **"Ver Plantillas"** de abajo para previsualizar en privado cualquier formulario.\n\n` +
            `🇪🇸 **| ${v.name} • Calidad y Organización |** 🇪🇸`
        )
        .setFooter({
            text: `${v.name} • Gestión de Postulaciones y Formularios`,
            iconURL: v.logoUrl
        })
        .setTimestamp();

    if (v.bannerUrl) {
        embed.setImage(v.bannerUrl);
    }

    return embed;
}

function buildPlantillasPanelRow() {
    return new ActionRowBuilder().addComponents(
        new ButtonBuilder()
            .setCustomId('btn_ver_plantillas_preview')
            .setLabel('Ver Plantillas')
            .setStyle(ButtonStyle.Secondary)
            .setEmoji('👁️')
    );
}

async function detectTicketOpenerId(channel, guild, staffId = null) {
    if (!channel || !guild) return null;
    try {
        // 1. Topic del canal (ej. ticketSystem.js -> "Usuario: tag (123456789012345678)")
        if (channel.topic) {
            const topicMatch = channel.topic.match(/\((\d{17,20})\)/);
            if (topicMatch) return topicMatch[1];
        }
        // 2. Permisos individuales del canal (usuario añadido como Overwrite de tipo Member que no sea bot ni Staff)
        if (channel.permissionOverwrites && channel.permissionOverwrites.cache) {
            for (const ow of channel.permissionOverwrites.cache.values()) {
                if (ow.type !== 1) continue; // 1 = Member
                if (ow.id === client.user?.id || ow.id === staffId) continue;
                const m = guild.members.cache.get(ow.id) || await guild.members.fetch(ow.id).catch(() => null);
                if (!m || m.user?.bot) continue;
                const mIsStaff = await isStaffMember(m, guild, m.id).catch(() => false);
                if (!mIsStaff) return m.id;
            }
        }
    } catch (_) { }
    return null;
}

function buildPlantillaCardEmbed({ plantillaKey, staffId, staffMention, targetUserId = null, isTicket = false, guildId = null }) {
    const data = getPlantillasData(guildId);
    const plantilla = data.plantillas?.[plantillaKey] || {
        nombre: 'Postulación',
        emoji: '📋',
        descripcion: 'Plantilla oficial de postulación',
        contenido: ''
    };

    const v = guildManager.resolveGuildVisuals(guildId, 'postulaciones');
    const gCfg = v.config;
    const files = [...v.files];
    const iconUrl = v.logoUrl || client.user.displayAvatarURL();

    const canalTickets = gCfg.CHANNEL_TICKETS_ID ? `<#${gCfg.CHANNEL_TICKETS_ID}>` : '`#tickets`';
    const canalNormativas = gCfg.CHANNEL_NORMATIVAS_ID ? `<#${gCfg.CHANNEL_NORMATIVAS_ID}>` : '`#normativas`';
    const greetingLine = targetUserId
        ? `👋 Hola <@${targetUserId}>, a continuación se te proporciona la **Plantilla Oficial** de **${plantilla.nombre}** para **${v.name}** \uD83C\uDDEA\uD83C\uDDF8.`
        : `👋 Estimado usuario, a continuación se te proporciona la **Plantilla Oficial** de **${plantilla.nombre}** para **${v.name}** \uD83C\uDDEA\uD83C\uDDF8.`;

    const embed = new EmbedBuilder()
        .setColor(v.color)
        .setAuthor({
            name: `PLANTILLA OFICIAL • ${plantilla.nombre.toUpperCase()} • ${v.name}`,
            iconURL: iconUrl
        })
        .setThumbnail(iconUrl)
        .setTitle(`${plantilla.emoji || '📋'} Formulario de ${plantilla.nombre}`)
        .setDescription(
            `\u200B\n` +
            `${greetingLine}\n\n` +
            `📝 **| Puedes consultar la normativa en,**\n` +
            `> ${canalNormativas} ❗\n\n` +
            `📁 **| Si tienes alguna duda consulta en,**\n` +
            `> ${canalTickets} ❗\n\n` +
            `📌 **| Instrucciones de Cumplimentación:**\n` +
            `> 1️⃣ Haz clic en el botón **"Copiar Plantilla"** abajo para obtener el texto limpio.\n` +
            `> 2️⃣ Rellena todos los apartados indicados.\n` +
            `> 3️⃣ Envía tu postulación completa en este mismo canal para su revisión.\n\n` +
            `\uD83C\uDDEA\uD83C\uDDF8 **| ¡Disfruta de ${v.name}! |** \uD83C\uDDEA\uD83C\uDDF8\n\n` +
            `🛡️ **Enviado por:** ${staffMention || `<@${staffId}>`}`
        )
        .setFooter({
            text: `${v.name} • Departamento de Atención y Soporte`,
            iconURL: iconUrl
        })
        .setTimestamp();

    if (v.bannerUrl) {
        embed.setImage(v.bannerUrl);
    }

    const row = new ActionRowBuilder().addComponents(
        new ButtonBuilder()
            .setCustomId(`btn_copiar_plantilla_${plantillaKey}`)
            .setLabel('Copiar Plantilla')
            .setStyle(ButtonStyle.Success)
            .setEmoji('📄')
    );

    return { embed, files, row };
}
function buildSubmittedPostulacionEmbed({ member, text, attachments = [], guildId = null }) {
    const rawText = (text || '').trim();
    if (rawText.length < 30) return null;

    const resolvedGuildId = guildId || member?.guild?.id || null;
    const isPrimary = !resolvedGuildId || guildManager.isPrimaryGuild(resolvedGuildId);
    const vSub = guildManager.resolveGuildVisuals(resolvedGuildId, 'postulaciones');

    // Detectar qué tipo de postulación es: primero revisar las plantillas propias del servidor, luego patrones generales
    let plantillaKey = 'desconocida';
    let nombre = 'Postulación';
    let emoji = '📋';
    let color = isPrimary ? 0x3498DB : vSub.color;

    if (!isPrimary) {
        const srvPlantillas = getPlantillasData(resolvedGuildId).plantillas || {};
        const normSubmitted = rawText.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
        for (const [k, p] of Object.entries(srvPlantillas)) {
            const pNameNorm = (p.nombre || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').trim();
            const firstLine = (p.contenido || '').split('\n').map(l => l.trim()).find(Boolean) || '';
            const firstLineNorm = firstLine.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9\s]/g, ' ').replace(/\s+/g, ' ').trim();
            if ((firstLineNorm.length >= 8 && normSubmitted.includes(firstLineNorm.slice(0, 22))) ||
                (pNameNorm.length >= 4 && normSubmitted.includes(pNameNorm) && (rawText.includes('➤') || rawText.includes(':') || rawText.includes('•')))) {
                plantillaKey = k;
                nombre = p.nombre || 'Postulación';
                emoji = p.emoji || '📋';
                color = vSub.color;
                break;
            }
        }
    }

    if (plantillaKey === 'desconocida') {
        if (/POSTULACI[OÓ]N\s*(?:PARA|-)?\s*STREAMER|Informaci[oó]n de creador|Media de espectadores/i.test(rawText)) {
            plantillaKey = 'streamer';
            nombre = 'Postulación para Streamer';
            emoji = '🎥';
            color = isPrimary ? 0x9B59B6 : vSub.color;
        } else if (/POSTULACI[OÓ]N\s*(?:A EQUIPO DE|A)?\s*STAFF|TxAdmin|LuxuAdmin|¿Por qu[eé] quieres ser staff/i.test(rawText)) {
            plantillaKey = 'postulacion_staff';
            nombre = 'Postulación a Staff';
            emoji = '🛡️';
            color = isPrimary ? 0xE67E22 : vSub.color;
        } else if (/POSTULACI[OÓ]N\s*(?:DE)?\s*NEGOCIO|Local deseado|Capital|Acepto la normativa de negocios/i.test(rawText)) {
            plantillaKey = 'postulacion_negocio';
            nombre = 'Postulación de Negocio';
            emoji = '💼';
            color = isPrimary ? 0x2ECC71 : vSub.color;
        } else if (/POSTULACI[OÓ]N\s*(?:DE\s*)?MAFIA|Requisitos para solicitar una mafia|¿Qué significa para vosotros ser una mafia/i.test(rawText)) {
            plantillaKey = 'postulacion_mafia';
            nombre = 'Postulación de Mafia';
            emoji = '💀';
            color = isPrimary ? 0x95A5A6 : vSub.color;
        } else if (/POSTULACI[OÓ]N\s*(?:DE\s*)?BANDA|Requisitos para solicitar una banda|¿Qué es para vosotros una banda/i.test(rawText)) {
            plantillaKey = 'postulacion_banda';
            nombre = 'Postulación de Banda';
            emoji = '🏴‍☠️';
            color = isPrimary ? 0xE74C3C : vSub.color;
        } else if (/WL-ORAL|¿Qué es el PowerGaming|¿Qué es el MetaGaming|¿Qué es el DeathMatch/i.test(rawText)) {
            plantillaKey = 'wl_oral';
            nombre = 'Postulación WL-Oral';
            emoji = '🎙️';
            color = isPrimary ? 0x1ABC9C : vSub.color;
        } else if (/WHITELIST\s+[A-Z]|DATOS OOC|DATOS IC|Historia del personaje/i.test(rawText)) {
            plantillaKey = 'whitelist';
            nombre = 'Postulación de Whitelist';
            emoji = '📄';
            color = isPrimary ? 0x3498DB : vSub.color;
        } else {
            // Si no coincide con ninguna plantilla oficial, no es un formulario completado
            return null;
        }
    }

    const logoPath = getLogoPath();
    const bannerRecibidaPath = path.join(__dirname, 'assets', 'postulacion_recibida.png');
    const files = isPrimary ? [] : [...vSub.files];
    if (isPrimary) {
        if (fs.existsSync(logoPath)) files.push(new AttachmentBuilder(logoPath, { name: 'logo.png' }));
        if (fs.existsSync(bannerRecibidaPath)) files.push(new AttachmentBuilder(bannerRecibidaPath, { name: 'postulacion_recibida.png' }));
    }

    // Reestructurar los campos del texto rellenado por el usuario
    const lines = rawText.split('\n');
    const sections = [];
    let currentHeader = '';
    let currentItems = []; // array de { q, a }

    // Limpiar y normalizar texto Unicode (convierte negritas/cursivas Unicode a texto estándar y elimina caracteres no alfanuméricos)
    const cleanAlpha = (str) => {
        return (str || '')
            .normalize('NFKD')
            .replace(/[\u0300-\u036f]/g, '')
            .replace(/[^\p{L}\p{N}\s]/gu, ' ')
            .replace(/\s+/g, ' ')
            .trim();
    };

    // Títulos o subtítulos conocidos para crear secciones limpias en cualquiera de las 7 plantillas
    const isHeaderLine = (rawLine) => {
        const norm = cleanAlpha(rawLine);
        if (!norm) return false;
        return /^(?:DATOS\s*OOC|DATOS\s*IC|INFORMACION\s*PERSONAL|INFORMACION\s*DEL?\s*(?:NEGOCIO|LA\s*ORGANIZACION|ORGANIZACION|LA\s*BANDA|CREADOR)|EXPERIENCIA|POSTULACION|DISPONIBILIDAD|SITUACIONES\s*HIPOTETICAS|SITUACIONES\s*DE\s*ROL|SITUACIONES|ESTADISTICAS|SOBRE\s*(?:EL\s*SERVIDOR|VILACITY)|COMPROMISO|NEGOCIO|IC|OOC|NORMATIVA|REQUISITOS|HISTORIA|OBSERVACIONES)/i.test(norm) && norm.length < 75;
    };

    // Limpiar y formatear encabezados como en el sistema de eventos: EMOJI **| TÍTULO:**
    const formatSectionHeader = (h) => {
        let clean = h.replace(/^[#*_\s\-–—]+|[#*_\s\-–—]+$/g, '').trim();
        const norm = cleanAlpha(clean);

        let defaultEmoji = '📌';
        if (/INFORMACION\s*PERSONAL|DATOS\s*OOC|OOC/i.test(norm)) defaultEmoji = '🆔';
        else if (/DATOS\s*IC|IC/i.test(norm)) defaultEmoji = '👤';
        else if (/EXPERIENCIA/i.test(norm)) defaultEmoji = '🎮';
        else if (/NORMATIVA/i.test(norm)) defaultEmoji = '📜';
        else if (/SITUACIONES/i.test(norm)) defaultEmoji = '📝';
        else if (/DISPONIBILIDAD/i.test(norm)) defaultEmoji = '📅';
        else if (/ESTADISTICAS/i.test(norm)) defaultEmoji = '📈';
        else if (/CREADOR|STREAMER/i.test(norm)) defaultEmoji = '🎥';
        else if (/SOBRE\s*EL\s*SERVIDOR/i.test(norm)) defaultEmoji = '🌐';
        else if (/COMPROMISO/i.test(norm)) defaultEmoji = '⭐';
        else if (/NEGOCIO/i.test(norm)) defaultEmoji = '💼';
        else if (/BANDA|MAFIA/i.test(norm)) defaultEmoji = '💀';
        else if (/HISTORIA/i.test(norm)) defaultEmoji = '📖';
        else if (/OBSERVACIONES/i.test(norm)) defaultEmoji = '👁️';

        let emojiMatch = clean.match(/^(\p{Extended_Pictographic}+)\s*(.*)$/u);
        let textH = emojiMatch ? emojiMatch[2] : clean;
        let em = emojiMatch ? emojiMatch[1] : defaultEmoji;

        textH = textH.replace(/^[|#*_\-\s]+|[|#*_\-\s]+$/g, '').trim();
        if (!textH.endsWith(':') && !textH.endsWith('?')) textH += ':';
        return `${em} **| ${textH}**`;
    };

    const flushCurrentSection = () => {
        if (currentItems.length > 0) {
            const formattedLines = currentItems.map(it => {
                if (it.q && it.a) {
                    return `> ✨ **| ${it.q}:**\n> 💬 *${it.a}*`;
                } else if (it.q) {
                    return `> ✨ **| ${it.q}:**\n> 💬 *(Sin respuesta)*`;
                } else {
                    return `> 💬 *${it.a}*`;
                }
            });
            sections.push({ title: currentHeader || '📌 **| Información General:**', text: formattedLines.join('\n>\n') });
            currentItems = [];
        }
    };

    for (let rawLine of lines) {
        let line = rawLine.trim();
        if (!line) continue;

        // Omitir líneas decorativas
        if (/^[-=━_─~*]{3,}$/.test(line)) continue;

        const norm = cleanAlpha(line);

        // Omitir títulos generales y mensajes de despedida/bienvenida o aceptaciones que ya están en la plantilla
        if (/^POSTULACI[OÓ]N/i.test(norm) || /^PLANTILLA/i.test(norm) || /^WHITELIST/i.test(norm) || /^WL\s*ORAL/i.test(norm)) {
            continue;
        }
        if (/^¿?Quieres formar parte|^Gracias por querer formar parte|^🍀? ¡?Mucha suerte|^Requisitos para solicitar|^Debe rellenar lo siguiente|^El equipo revisara|^Acepto la normativa/i.test(norm)) {
            continue;
        }

        // Detectar si la línea es un encabezado de sección
        if (isHeaderLine(line)) {
            flushCurrentSection();
            currentHeader = formatSectionHeader(line);
            continue;
        }

        // Comprobar si es un campo/pregunta (empieza por viñeta tipo ➤, •, o contiene dos puntos fuera de URLs y horas)
        const isBulletField = /^[➤•\-*►→]\s*/.test(line);
        const hasColon = line.includes(':');
        const isUrlLine = /https?:\/\//i.test(line) && !isBulletField;
        const isTimePattern = /\b\d{1,2}:\d{2}\b/.test(line) && !isBulletField && !line.includes('?') && !/^[A-ZÁÉÍÓÚa-záéíóú\s]{2,25}:/.test(line);

        if ((isBulletField || (hasColon && !isUrlLine && !isTimePattern)) && (line.endsWith('?') || /^[A-ZÁÉÍÓÚa-záéíóú¿¡\s()/,]{2,60}:/.test(line) || isBulletField)) {
            let question = '';
            let answer = '';

            if (hasColon) {
                const httpMatch = line.search(/https?:\/\//i);
                let colonIdx = -1;
                if (httpMatch !== -1) {
                    const beforeHttp = line.substring(0, httpMatch);
                    colonIdx = beforeHttp.indexOf(':');
                } else {
                    colonIdx = line.indexOf(':');
                }

                if (colonIdx !== -1) {
                    question = line.substring(0, colonIdx).replace(/^[➤•\-*►→|\s]+/, '').trim();
                    answer = line.substring(colonIdx + 1).trim();
                } else {
                    question = line.replace(/^[➤•\-*►→|\s]+/, '').trim();
                }
            } else {
                question = line.replace(/^[➤•\-*►→|\s]+/, '').trim();
            }

            // Quitar caracteres asterisco o guión que se usan como placeholder de respuesta vacía
            if (answer === '*' || answer === '-' || answer === '_') {
                answer = '';
            }

            currentItems.push({ q: question, a: answer });
        } else {
            // Es la respuesta al campo anterior (o línea continua)
            let cleanVal = line.replace(/^[*\-|•➤►→>\s]+/, '').trim();
            if (cleanVal && cleanVal !== '*' && cleanVal !== '-' && cleanVal !== '_') {
                if (cleanAlpha(cleanVal).startsWith('Mucha suerte') || cleanAlpha(cleanVal).startsWith('El equipo revisara') || cleanAlpha(cleanVal).startsWith('Acepto la normativa')) {
                    continue;
                }
                if (currentItems.length > 0) {
                    const lastItem = currentItems[currentItems.length - 1];
                    if (!lastItem.a) {
                        lastItem.a = cleanVal;
                    } else {
                        lastItem.a += ` ${cleanVal}`;
                    }
                } else {
                    currentItems.push({ q: '', a: cleanVal });
                }
            }
        }
    }

    flushCurrentSection();

    let formattedBody = '';
    if (sections.length > 0) {
        formattedBody = sections.map(sec => `${sec.title}\n${sec.text}`).join('\n\n\u200B\n');
    } else {
        formattedBody = `\`\`\`text\n${rawText.slice(0, 3500)}\n\`\`\``;
    }

    // Truncar con seguridad si excede el límite de Embed description (4096 caracteres)
    if (formattedBody.length > 3700) {
        formattedBody = formattedBody.slice(0, 3650) + '\n\n... *(texto truncado por longitud)*';
    }

    const subIconUrl = vSub.logoUrl || (isPrimary && fs.existsSync(logoPath) ? 'attachment://logo.png' : client.user.displayAvatarURL());
    const staffRoleNotifyId = isPrimary ? '1538191116610838691' : (vSub.config?.ROLE_STAFF_ID || '');
    const notifyLine = staffRoleNotifyId ? `🔔 **Notificación enviada a:** <@&${staffRoleNotifyId}>\n` : '';

    const embed = new EmbedBuilder()
        .setColor(color)
        .setAuthor({
            name: `${nombre.toUpperCase()} • ${vSub.name}`,
            iconURL: subIconUrl
        })
        .setThumbnail(subIconUrl)
        .setTitle(`${emoji} ${nombre} Presentada`)
        .setDescription(
            `\u200B\n\n` +
            `${notifyLine}` +
            `👤 **Postulante:** <@${member.id}>\n` +
            `📅 **Fecha de Envío:** <t:${Math.floor(Date.now() / 1000)}:F>\n\n` +
            `\u200B\n` +
            formattedBody + '\n\n' +
            `\u200B\n` +
            `🇪🇸 **| ${vSub.name} • Departamento de Postulaciones |** 🇪🇸`
        )
        .setFooter({
            text: `${vSub.name} • Formulario Registrado • ID: ${member.id}`,
            iconURL: subIconUrl
        })
        .setTimestamp();

    const firstImg = (attachments && attachments.length > 0)
        ? attachments.find(att => att.contentType?.startsWith('image/') || att.url?.match(/\.(png|jpg|jpeg|gif|webp)$/i))
        : null;
    if (firstImg) {
        embed.setImage(firstImg.url);
    } else if (isPrimary && fs.existsSync(bannerRecibidaPath)) {
        embed.setImage('attachment://postulacion_recibida.png');
    } else if (!isPrimary && vSub.bannerUrl) {
        embed.setImage(vSub.bannerUrl);
    }

    return { embed, files, color };
}
// ==========================================
// SISTEMA DE SANCIONES Y MODERACIÓN STAFF (VALLECAS RP)
// ==========================================
const SANCIONES_FILE = path.join(__dirname, 'sanciones.json');
const pendingSancionesAwaitingImage = new Map(); // staffId -> { targetId, targetTag, reason, punishment, involvedStaff, channelId, expiresAt }

function getSancionesFileForGuild(guildId = null) {
    if (!guildId || guildManager.isPrimaryGuild(guildId)) return SANCIONES_FILE;
    return path.join(__dirname, `sanciones_${guildId}.json`);
}

function getSancionesData(guildId = null) {
    const targetFile = getSancionesFileForGuild(guildId);
    if (fs.existsSync(targetFile)) {
        try {
            return JSON.parse(fs.readFileSync(targetFile, 'utf8'));
        } catch (e) {
            console.error(`Error al leer ${targetFile}:`, e);
        }
    }
    return [];
}

async function saveSancionRecord(sancionObj) {
    const guildId = sancionObj.guildId || null;
    const isPrimary = !guildId || guildManager.isPrimaryGuild(guildId);
    const targetFile = getSancionesFileForGuild(guildId);
    const data = getSancionesData(guildId);
    const cleanRecord = {
        id: sancionObj.id,
        reporterId: sancionObj.reporterId,
        reporterTag: sancionObj.reporterTag,
        targetId: sancionObj.targetId,
        targetTag: sancionObj.targetTag,
        reason: sancionObj.reason,
        punishment: sancionObj.punishment,
        involvedStaff: sancionObj.involvedStaff,
        imageUrl: sancionObj.imageUrl,
        videoUrl: sancionObj.videoUrl,
        channelId: sancionObj.channelId,
        timestamp: new Date().toISOString()
    };

    data.push(cleanRecord);
    try {
        if (data.length > 500) {
            data.splice(0, data.length - 500);
        }
        fs.writeFileSync(targetFile, JSON.stringify(data, null, 2), 'utf8');
    } catch (e) {
        console.error(`Error al guardar ${targetFile}:`, e);
    }
    if (isMongoConnected) {
        try {
            const TargetModel = isPrimary
                ? SancionModel
                : guildManager.getGuildModel(guildId, 'Sancion', sancionSchema);
            await TargetModel.create(cleanRecord);
        } catch (e) {
            console.error('Error guardando sancion en Mongo:', e);
        }
    }
}

function buildSancionesPanelEmbed(guildId = null) {
    const v = guildManager.resolveGuildVisuals(guildId, 'sanciones');
    const embed = new EmbedBuilder()
        .setColor(v.color)
        .setAuthor({
            name: `SISTEMA DE SANCIONES • ${v.name}`,
            iconURL: v.logoUrl
        })
        .setThumbnail(v.logoUrl)
        .setTitle('🚨 REGISTRO OFICIAL DE SANCIONES Y SANCIONADOS')
        .setDescription(
            `Bienvenido al **Panel Oficial de Registro de Sanciones** para el equipo de Staff de **${v.name}** 🇪🇸.\n\n` +
            `Este canal está destinado a mantener un control estricto, transparente y unificado de todas las faltas, advertencias y expulsiones aplicadas a usuarios en la comunidad.\n\n` +
            `📋 **¿Cómo registrar una nueva sanción?**\n` +
            `> 1️⃣ Pulsa el botón **"🚨 Registrar Sanción"** aquí abajo.\n` +
            `> 2️⃣ Rellena el formulario con la **ID del sancionado**, la **sanción/escenarios** y el **motivo**.\n` +
            `> 3️⃣ Envía la(s) **captura(s) o vídeo de prueba** en el chat cuando el bot te lo solicite.\n\n` +
            `💡 *El bot detectará automáticamente tu nombre de Staff y generará el expediente oficial con formato blindado.*`
        )
        .setFooter({
            text: `${v.name} • Registro Interno Exclusivo de Moderación`,
            iconURL: v.logoUrl
        })
        .setTimestamp();

    if (v.bannerUrl) {
        embed.setImage(v.bannerUrl);
    }

    return embed;
}

function buildSancionesPanelRow() {
    return new ActionRowBuilder().addComponents(
        new ButtonBuilder()
            .setCustomId('btn_abrir_modal_sancion')
            .setLabel('🚨 Registrar Sanción')
            .setStyle(ButtonStyle.Danger)
            .setEmoji('📝')
    );
}

function buildSancionCardEmbed({ id, reporterId, reporterTag, targetId, targetTag, reason, punishment, involvedStaff, imageUrl, imageAttachment, mediaFiles = [], videoUrl = null, guildId = null }) {
    const vSanInit = guildManager.resolveGuildVisuals(guildId);
    const files = [...vSanInit.files];

    const reporterMention = `<@${reporterId}>`;
    const targetMention = targetId ? `<@${targetId}>` : `\`${targetTag || 'Usuario'}\``;
    const staffImplicados = involvedStaff && involvedStaff.trim() ? involvedStaff : reporterMention;

    // Espaciador invisible de ancho completo para expandir la tarjeta al 100% de anchura en Discord
    const wideSpacer = '\u3000'.repeat(38);

    // Si hay un archivo de vídeo adjunto o enlace externo
    const videoFiles = Array.isArray(mediaFiles) ? mediaFiles.filter(f => f.name.endsWith('.mp4') || f.name.endsWith('.mov') || f.name.endsWith('.webm') || f.name.endsWith('.mkv') || f.name.endsWith('.avi')) : [];
    const imageFiles = Array.isArray(mediaFiles) ? mediaFiles.filter(f => !videoFiles.includes(f)) : [];

    let videoSection = '';
    if (videoUrl) {
        videoSection = `🎥 **Vídeo / Clip de Prueba:**\n> 🔗 [Ver Grabación de Prueba](${videoUrl})\n\n`;
    }

    const vSan = guildManager.resolveGuildVisuals(guildId);
    const galleryUrl = `https://server.rp/sanciones/${id || Date.now()}`;
    const mainEmbed = new EmbedBuilder()
        .setColor(vSan.color)
        .setAuthor({
            name: `SISTEMA DE SANCIONES • ${vSan.name}`,
            iconURL: vSan.logoUrl
        })
        .setURL(galleryUrl)
        .setDescription(
            `**🚨 ACTA DISCIPLINARIA • EXPEDIENTE #${id || Date.now().toString().slice(-4)}**\n\n` +
            `Este expediente certifica la resolución disciplinaria oficial aplicada dentro de la comunidad de **${vSan.name}** 🇪🇸.\n\n` +
            `👤 **| Información del Reporte y Staff:**\n` +
            `> 👮 **Quien reporta:** ${reporterMention}\n` +
            `> 🎯 **A quien se reporta:** ${targetMention}\n` +
            `> ⚖️ **Sanción / Escenarios:** \`${punishment || 'Sanción Aplicada'}\`\n` +
            `> 🛡️ **Staff implicados:** ${staffImplicados}\n\n` +
            `📝 **| Breve explicación:**\n` +
            `> ${reason || 'Sin explicación adicional'}\n\n` +
            videoSection +
            `🇪🇸 **| ¡Gracias por ayudar a ${vSan.name}! |** 🇪🇸`
        )
        .setFooter({
            text: `${vSan.name} • Registro Oficial de Moderación`,
            iconURL: vSan.logoUrl
        })
        .setTimestamp();

    const embeds = [mainEmbed];

    // Adjuntar las fotos directamente al contenedor del acta dentro del MISMO mensaje
    if (Array.isArray(mediaFiles) && mediaFiles.length > 0) {
        if (imageFiles.length > 0) {
            imageFiles.forEach(f => files.push(f));
            mainEmbed.setImage(`attachment://${imageFiles[0].name}`);

            if (imageFiles.length > 1) {
                // Todas las fotos comparten exactamente la misma URL para unificarse en el visor y mosaico
                for (let i = 1; i < imageFiles.length && i < 10; i++) {
                    const extraEmbed = new EmbedBuilder()
                        .setURL(galleryUrl)
                        .setImage(`attachment://${imageFiles[i].name}`);
                    embeds.push(extraEmbed);
                }
            }
        }
    } else if (imageAttachment) {
        files.push(imageAttachment);
        mainEmbed.setImage(`attachment://${imageAttachment.name}`);
    } else if (imageUrl && (imageUrl.startsWith('http://') || imageUrl.startsWith('https://'))) {
        mainEmbed.setImage(imageUrl);
    }

    return { embeds, embed: mainEmbed, files, videoFiles };
}

// ==========================================
// SISTEMA DE EVENTOS OFICIALES (VALLECAS RP)
// ==========================================
const EVENTOS_FILE = path.join(__dirname, 'eventos.json');
const pendingEventosAwaitingImage = new Map(); // staffId -> { id, reporterId, reporterTag, title, description, hora, lugar, organiza, ping, channelId, expiresAt }

function getEventosFileForGuild(guildId = null) {
    if (!guildId || guildManager.isPrimaryGuild(guildId)) return EVENTOS_FILE;
    return path.join(__dirname, `eventos_${guildId}.json`);
}

function getEventosData(guildId = null) {
    const targetFile = getEventosFileForGuild(guildId);
    if (fs.existsSync(targetFile)) {
        try {
            return JSON.parse(fs.readFileSync(targetFile, 'utf8'));
        } catch (e) {
            console.error(`Error al leer ${targetFile}:`, e);
        }
    }
    return [];
}

async function saveEventoRecord(eventoObj) {
    const guildId = eventoObj.guildId || null;
    const isPrimary = !guildId || guildManager.isPrimaryGuild(guildId);
    const targetFile = getEventosFileForGuild(guildId);
    const data = getEventosData(guildId);
    const cleanRecord = {
        id: eventoObj.id,
        reporterId: eventoObj.reporterId,
        reporterTag: eventoObj.reporterTag,
        title: eventoObj.title,
        description: eventoObj.description,
        hora: eventoObj.hora,
        lugar: eventoObj.lugar,
        organiza: eventoObj.organiza,
        ping: eventoObj.ping,
        imageUrl: eventoObj.imageUrl,
        channelId: eventoObj.channelId,
        timestamp: new Date().toISOString()
    };

    data.push(cleanRecord);
    try {
        if (data.length > 500) {
            data.splice(0, data.length - 500);
        }
        fs.writeFileSync(targetFile, JSON.stringify(data, null, 2), 'utf8');
    } catch (e) {
        console.error(`Error al guardar ${targetFile}:`, e);
    }
    if (isMongoConnected) {
        try {
            const TargetModel = isPrimary
                ? EventoModel
                : guildManager.getGuildModel(guildId, 'Evento', eventoSchema);
            await TargetModel.create(cleanRecord);
        } catch (e) {
            console.error('Error guardando evento en Mongo:', e);
        }
    }
}

function buildEventosPanelEmbed(guildId = null) {
    const v = guildManager.resolveGuildVisuals(guildId, 'eventos');
    const embed = new EmbedBuilder()
        .setColor(v.color)
        .setAuthor({
            name: `SISTEMA DE EVENTOS | ${v.name}`,
            iconURL: v.logoUrl
        })
        .setThumbnail(v.logoUrl)
        .setTitle('🎉 GESTIÓN Y PUBLICACIÓN OFICIAL DE EVENTOS')
        .setDescription(
            `Bienvenido al **Panel Oficial de Publicación de Eventos** para el equipo de Staff de **${v.name}** 🇪🇸.\n\n` +
            `Este sistema permite anunciar quedadas, exhibiciones, carreras, fiestas y eventos especiales de la ciudad con una maquetación automática y diseño prémium.\n\n` +
            `📋 **¿Cómo publicar un nuevo evento?**\n` +
            `> 1️⃣ Pulsa el botón **"📢 Publicar Evento"** aquí abajo.\n` +
            `> 2️⃣ Pega todo el **texto con la información** (el bot detectará y maquetará el título, hora, lugar, organizador y actividades automáticamente).\n` +
            `> 3️⃣ Envía el **cartel / flyer / foto** en el chat cuando el bot te lo solicite.\n\n` +
            `💡 *El bot publicará el anuncio automáticamente en los canales oficiales de eventos con mención @everyone y formato de lujo.*`
        )
        .setFooter({
            text: `${v.name} • Sistema Oficial de Eventos Staff`,
            iconURL: v.logoUrl
        })
        .setTimestamp();

    if (v.bannerUrl) {
        embed.setImage(v.bannerUrl);
    }

    return embed;
}

function buildEventosPanelRow() {
    return new ActionRowBuilder().addComponents(
        new ButtonBuilder()
            .setCustomId('btn_abrir_modal_evento')
            .setLabel('Publicar Evento')
            .setStyle(ButtonStyle.Primary)
            .setEmoji('📢')
    );
}

function buildEventoCardEmbed({ id, reporterId, reporterTag, title, description, hora, lugar, organiza, ping, imageUrl, imageAttachment, mediaFiles = [], guildId = null }) {
    const vEv = guildManager.resolveGuildVisuals(guildId);
    const files = [...vEv.files];

    const evCanalGeneral = vEv.config.CHANNEL_GENERAL_ID ? `<#${vEv.config.CHANNEL_GENERAL_ID}>` : '`#general`';

    // Helpers de limpieza de texto/emojis/markdown
    const stripMd = (s) => String(s || '').replace(/\*\*/g, '').replace(/__/g, '').replace(/`/g, '').trim();
    const stripLeadDecor = (s) => String(s || '')
        .replace(/^[\s•\-–—*▪▸►➤➢➔➜→»·]+/u, '')
        .replace(/^(?:[\p{Extended_Pictographic}\uFE0F\u200D\u20E3\u{1F1E6}-\u{1F1FF}]|\s)+/u, '')
        .trim();
    const stripLeadBulletsOnly = (s) => String(s || '').replace(/^[\s•\-–—▪▸►➤➢➔➜→»·]+/u, '').replace(/^\*(?!\*)\s*/, '').trim();
    const extractFirstEmoji = (s) => {
        const cleaned = stripLeadBulletsOnly(stripMd(s));
        const m = cleaned.match(/^((?:[\p{Extended_Pictographic}\u{1F1E6}-\u{1F1FF}][\uFE0F\u200D\u20E3]?)+)/u);
        return m ? m[1] : '';
    };
    const formatSectionTitle = (rawHeader) => {
        const noBullets = stripLeadBulletsOnly(rawHeader);
        const noMd = stripMd(noBullets);
        const em = extractFirstEmoji(noMd);
        let textH = stripLeadDecor(noMd).replace(/^\|\s*/, '').trim();
        if (!textH) return null;
        if (!textH.endsWith(':') && !textH.endsWith('?') && !textH.endsWith('!')) textH += ':';
        return `${em || '✨'} **| ${textH}**`;
    };

    // Procesar y reestructurar el texto libre que introduce el Staff de forma inteligente
    const rawText = (description || '').trim();
    let extractedTitle = stripMd(title || '').trim();
    let extractedHook = [];
    let extractedIntro = [];
    let extractedFecha = '';
    let extractedHora = stripMd(hora || '').trim();
    let extractedHoraExtra = [];
    let extractedLugar = stripMd(lugar || '').trim();
    let extractedOrganiza = stripMd(organiza || '').trim();
    let extractedDressCode = '';
    let extractedPremio = '';
    let extractedInscripcion = '';
    let sectionsMap = []; // [{ header, items: [] }]
    let currentSection = null;
    let extractedOutro = [];
    let extractedSlogan = [];
    let eventTitleClean = extractedTitle;

    const pushToSection = (header, item) => {
        const cleanItem = stripLeadBulletsOnly(item).trim();
        if (!cleanItem) return;
        if (!currentSection) {
            currentSection = { header: header || '✨ **| Detalles y Actividades:**', items: [] };
            sectionsMap.push(currentSection);
        }
        currentSection.items.push(cleanItem);
    };

    const startNewSection = (formattedHeader) => {
        if (!formattedHeader) return;
        currentSection = { header: formattedHeader, items: [] };
        sectionsMap.push(currentSection);
    };

    if (rawText) {
        // Sanitizar menciones como @everyone, @here o roles para que no se dupliquen dentro del embed
        const sanitizedText = rawText.replace(/@(everyone|here|<@&?\d+>)/gi, '').trim();
        let lines = sanitizedText.split(/\r?\n/).map(l => l.trim()).filter(Boolean);

        // Si no se proporcionó título separado, detectar si la primera línea es un encabezado/título
        if (!extractedTitle && lines.length > 0) {
            const firstPlain = stripMd(lines[0]);
            const firstCore = stripLeadDecor(firstPlain);
            const isTitleCandidate =
                /^(?:EVENTO|QUEDADA|EXHIBICI[OÓ]N|CARRERA|FIESTA|TORNEO|RUTA|ROBO|BATALLA|CONCENTRACI[OÓ]N|TEQU[IÍ]\-LA\-LA|DISCOTECA|GALA|INAUGURACI[OÓ]N|NOCHE|PRESENTA|B[UÚ]SQUEDA|BOXEO|COMBATE|PELEA|CONCIERTO|VELADA|COPA|GRAN\s+PREMIO)/i.test(firstCore) ||
                (firstCore.length > 4 && firstCore.length < 75 && !/^(?:hora|horario|lugar|ubicaci[oó]n|organiza|fecha|d[ií]a|dress|c[oó]digo|canarias|¡|¿|\-|\•|\*)/i.test(firstCore) && !firstCore.includes('...') && !firstCore.endsWith('.'));

            if (isTitleCandidate) {
                extractedTitle = firstCore.replace(/[\p{Extended_Pictographic}\uFE0F\u200D]+$/gu, '').trim();
                lines = lines.slice(1);
            }
        }

        eventTitleClean = (extractedTitle || 'EVENTO OFICIAL DE LA COMUNIDAD')
            .replace(/^[\s\p{Extended_Pictographic}\uFE0F\u200D|]+|[\s\p{Extended_Pictographic}\uFE0F\u200D|]+$/gu, '')
            .trim() || 'EVENTO OFICIAL DE LA COMUNIDAD';

        const serverNameUpper = (vEv.name || 'VALLECAS RP').toUpperCase();

        for (let i = 0; i < lines.length; i++) {
            const rawLine = lines[i];
            const plainLine = stripMd(rawLine);
            const coreLine = stripLeadDecor(plainLine);
            const hasBulletPrefix = /^[\s•\-–—▪▸►➤➢➔➜→»·]/.test(rawLine) || /^\*(?!\*)\s+/.test(rawLine);
            const leadEmoji = extractFirstEmoji(plainLine);

            // Ignorar separadores decorativos vacíos (----, ====, ────)
            if (/^[\-_═─=*~·•\s]{3,}$/.test(plainLine)) continue;

            // Ignorar repeticiones exactas del título
            const cleanLineLower = coreLine.toLowerCase().replace(/[^a-z0-9áéíóúñ]/g, '');
            const titleLower = eventTitleClean.toLowerCase().replace(/[^a-z0-9áéíóúñ]/g, '');
            if (cleanLineLower && cleanLineLower === titleLower && cleanLineLower.length > 5) {
                continue;
            }

            // 1) Campos clave estructurados (soporta **negritas**, viñetas y emojis con selector FE0F)
            const matchKV = (rx) => {
                const m = coreLine.match(rx);
                if (!m) return null;
                return m[1].replace(/^[:\s\-–—]+/, '').trim();
            };

            const valFecha = matchKV(/^(?:fecha|d[ií]a)\s*:\s*(.+)$/i);
            const valHora = matchKV(/^(?:hora|horario|hora\s+peninsular|pen[ií]nsula|espa[ñn]a)\s*:\s*(.+)$/i);
            const valCanarias = matchKV(/^(?:canarias|hora\s+canaria|islas\s+canarias)\s*:\s*(.+)$/i);
            const valLugar = matchKV(/^(?:lugar|ubicaci[oó]n|punto\s+de\s+salida|punto\s+de\s+encuentro|sitio|localizaci[oó]n|zona)\s*:\s*(.+)$/i);
            const valDestino = matchKV(/^destino\s*:\s*(.+)$/i);
            const valPremio = matchKV(/^(?:premio|premios|bote|recompensa)\s*:\s*(.+)$/i);
            const valOrganiza = matchKV(/^(?:organiza|organizador|organizaci[oó]n|anfitri[oó]n)\s*:\s*(.+)$/i);
            const valDress = matchKV(/^(?:dress\s*code|dresscode|vestimenta|c[oó]digo\s+de\s+vestimenta)\s*:\s*(.+)$/i);
            const valInscripcion = matchKV(/^(?:inscripci[oó]n|inscripciones|entrada|acceso)\s*:\s*(.+)$/i);

            if (valFecha) {
                if (!extractedFecha) extractedFecha = valFecha;
                continue;
            }
            if (valHora) {
                if (!extractedHora) extractedHora = valHora;
                else extractedHoraExtra.push(valHora);
                continue;
            }
            if (valCanarias) {
                extractedHoraExtra.push(`Canarias: ${valCanarias}`);
                continue;
            }
            if (valLugar) {
                if (!extractedLugar) extractedLugar = valLugar;
                continue;
            }
            if (valDestino) {
                extractedLugar = extractedLugar ? `${extractedLugar} ➔ ${valDestino}` : valDestino;
                continue;
            }
            if (valPremio) {
                if (!extractedPremio) extractedPremio = valPremio;
                continue;
            }
            if (valOrganiza) {
                if (!extractedOrganiza) extractedOrganiza = valOrganiza;
                continue;
            }
            if (valDress) {
                if (!extractedDressCode) extractedDressCode = valDress;
                continue;
            }
            if (valInscripcion) {
                if (!extractedInscripcion) extractedInscripcion = valInscripcion;
                continue;
            }

            // 2) Frase explícita de ubicación con 📍 o "El lugar..."
            if (!extractedLugar && ((leadEmoji && /[📍📌🗺]/u.test(leadEmoji)) || /^(?:el\s+lugar|la\s+ubicaci[oó]n|ubicaci[oó]n)\s+/i.test(coreLine))) {
                extractedLugar = coreLine;
                continue;
            }

            // 3) Fecha directa sin etiqueta ("Sábado 14 de diciembre")
            if (!extractedFecha && /^(?:lunes|martes|mi[eé]rcoles|jueves|viernes|s[aá]bado|domingo)\s+\d+/i.test(coreLine)) {
                extractedFecha = coreLine;
                continue;
            }

            // 4) Slogan / firma del servidor (ej. "VALLECAS RP | DONDE SE FORJAN LAS LEYENDAS. 🥊")
            if (coreLine.toUpperCase().includes(`${serverNameUpper} |`) || coreLine.toUpperCase().includes('DONDE SE FORJAN')) {
                extractedSlogan.push(plainLine);
                continue;
            }

            // 5) Subtítulos / encabezados de sección (terminan en ":" sin contenido tras ":", o encabezados claros de sección)
            const endsWithColonHeader = !hasBulletPrefix && /:\s*$/.test(coreLine) && coreLine.length >= 3 && coreLine.length <= 65;
            const isKnownSectionHeader = !hasBulletPrefix && /^(?:¿QU[EÉ]\s+OS\s+ESPERA\??|¿DE\s+QU[EÉ]\s+BANDO\s+VAS\??|ACTIVIDADES|PREMIOS|PROGRAMA|REQUISITOS|DETALLES|NORMAS|REGLAS|SEGURIDAD|APUESTAS|COMBATES|CATEGOR[IÍ]AS|DIN[AÁ]MICA|HORARIOS|INSCRIPCIONES|RECOMENDACIONES)/i.test(coreLine) && coreLine.length <= 65;

            if (endsWithColonHeader || isKnownSectionHeader) {
                startNewSection(formatSectionTitle(plainLine));
                continue;
            }

            // 6) Pregunta o llamada a la acción potente (outro / cierre)
            const isClosingCTA =
                /arranca el motor|prepara tu coche|prepara tu 4x4|re[uú]ne a tu gente|ven a presumir|no te lo pierdas|te esperamos|prepara tu m[aá]quina|que empiece la fiesta|que empiece la guerra|no faltes|salvar la noche|etiqueta a tu|ser[aá]s t[uú]|corre\.\s*esc[oó]ndete|tienes lo necesario|est[aá]s preparado|est[aá]s listo|te atreves|demuestra qui[eé]n manda|subir al ring|nos vemos all[ií]/i.test(coreLine);

            if (isClosingCTA && !hasBulletPrefix) {
                const cleanOutro = plainLine.replace(/^[•\-*🔥\s]+|[🔥\s]+$/gu, '').trim();
                if (cleanOutro) extractedOutro.push(cleanOutro);
                continue;
            }

            // 7) Frase gancho corta al principio antes de cualquier sección (ej. "🥊 ¡Esta noche se decide quién manda en el ring!")
            if (!currentSection && !hasBulletPrefix && extractedIntro.length === 0 && extractedHook.length === 0 && (coreLine.startsWith('¡') || coreLine.endsWith('!')) && coreLine.length <= 95) {
                extractedHook.push(leadEmoji ? `${leadEmoji} **${coreLine}**` : `**${coreLine}**`);
                continue;
            }

            // 8) Viñetas explícitas o líneas dentro de una sección ya abierta
            if (hasBulletPrefix) {
                pushToSection('✨ **| Detalles y Actividades:**', rawLine);
                continue;
            }

            if (currentSection) {
                // Si ya estamos dentro de una sección con viñetas y llega una frase larga narrativa nueva tras un cierre, o una viñeta sin punto
                if (coreLine.length <= 130) {
                    pushToSection(currentSection.header, rawLine);
                } else {
                    extractedIntro.push(rawLine);
                }
                continue;
            }

            // 9) Resto de párrafos narrativos -> Introducción limpia
            if (leadEmoji && coreLine.length < 75 && !coreLine.includes('.') && i > 0) {
                pushToSection('✨ **| Detalles y Actividades:**', rawLine);
            } else {
                extractedIntro.push(rawLine);
            }
        }
    }

    if (!eventTitleClean) eventTitleClean = 'EVENTO OFICIAL DE LA COMUNIDAD';

    // Determinar emojis del título PRIORIZANDO el título del evento sobre el cuerpo
    let titleEmojiLeft = '🎉🔥';
    let titleEmojiRight = '🔥✨';
    const titleOnlyLower = eventTitleClean.toLowerCase();
    const combinedFullText = `${titleOnlyLower} ${rawText.toLowerCase()}`;

    const detectTheme = (txt) => {
        if (/\b(boxeo|combate|ring|pelea|mma|ufc|lucha|velada|torneo\s+de\s+lucha)\b/i.test(txt)) return ['🥊🔥', '🔥🏆'];
        if (/\b(coche|coches|motor|carrera|carreras|drift|tuning|taller|pit\s*stop|4x4|motos|rally|exhibici[oó]n\s+de\s+coches|ruta\s+de)\b/i.test(txt)) return ['🚗🔥', '🔥🏁'];
        if (/\b(tequ|fiesta|discoteca|disco|copa|copas|shot|concierto|dj|bahama|club|gala|inauguraci[oó]n|noche\s+de|after|piscina)\b/i.test(txt)) return ['🍸🔥', '🔥🥂'];
        if (/\b(asesino|superviviente|cacer[ií]a|purga|guerra|batalla|isla|torneo|paintball|airsoft)\b/i.test(txt)) return ['⚔️🔥', '🔥🏆'];
        if (/\b(robo|atraco|mafia|banda|bandas|clandestin|ilegal|polic[ií]a|narc)\b/i.test(txt)) return ['💰🔥', '🔥🔫'];
        return null;
    };

    const theme = detectTheme(titleOnlyLower) || detectTheme(combinedFullText);
    if (theme) {
        titleEmojiLeft = theme[0];
        titleEmojiRight = theme[1];
    }

    // Construcción limpia y bien espaciada del embed
    const descSections = [];
    descSections.push('\u200B');

    // 1. Gancho inicial + Introducción narrativa
    if (extractedHook.length > 0) {
        descSections.push(extractedHook.join('\n'));
    }
    if (extractedIntro.length > 0) {
        descSections.push((extractedHook.length > 0 ? '\n' : '') + extractedIntro.join('\n\n'));
    }

    // 2. Bloque de Datos Clave (Fecha, Hora + Canarias, Lugar, Premio, Inscripción, Organiza, Dress Code)
    const infoFields = [];
    if (extractedFecha) infoFields.push(`> 📅 **DÍA / FECHA:** \`${extractedFecha}\``);
    if (extractedHora || extractedHoraExtra.length > 0) {
        const horaParts = [];
        if (extractedHora) horaParts.push(`\`${extractedHora}\``);
        for (const extraH of extractedHoraExtra) horaParts.push(`\`${extraH}\``);
        infoFields.push(`> 🕐 **HORA:** ${horaParts.join(' • ')}`);
    }
    if (extractedLugar) infoFields.push(`> 📍 **LUGAR:** ${extractedLugar}`);
    if (extractedPremio) infoFields.push(`> 💰 **PREMIO:** \`${extractedPremio}\``);
    if (extractedInscripcion) infoFields.push(`> 🎟️ **INSCRIPCIÓN / ACCESO:** ${extractedInscripcion}`);
    if (extractedOrganiza) infoFields.push(`> 👑 **ORGANIZA:** ${extractedOrganiza}`);
    if (extractedDressCode) infoFields.push(`> 👔 **DRESS CODE:** ${extractedDressCode}`);

    if (infoFields.length > 0) {
        descSections.push(`\n📌 **| Información del Evento:**\n${infoFields.join('\n')}`);
    }

    // 3. Secciones estructuradas con espacio limpio entre cada sección
    for (const sec of sectionsMap) {
        if (!sec.items || sec.items.length === 0) continue;
        const itemsText = sec.items.map(p => `> • ${p}`).join('\n');
        descSections.push(`\n${sec.header}\n${itemsText}`);
    }

    // 4. Llamada a la acción + Slogan
    const closingLines = [];
    if (extractedOutro.length > 0) {
        for (const o of extractedOutro) {
            closingLines.push(`🔥 **${o}**`);
        }
    } else {
        closingLines.push(`🔥 **¡No faltes y ven a disfrutar del evento con toda la comunidad!**`);
    }
    if (extractedSlogan.length > 0) {
        for (const sl of extractedSlogan) {
            closingLines.push(`*${sl}*`);
        }
    }
    descSections.push(`\n${closingLines.join('\n')}`);

    // 5. Cierre oficial
    descSections.push(`\n🌍 **| Comenta y comparte el evento con la comunidad:**\n> ${evCanalGeneral} ❗\n\n🇪🇸 **| ¡Disfruta de ${vEv.name}! |** 🇪🇸`);

    let finalDescription = descSections.join('\n');
    if (finalDescription.length > 4050) {
        finalDescription = finalDescription.slice(0, 4040) + '...';
    }

    const mainEmbed = new EmbedBuilder()
        .setColor(vEv.color)
        .setAuthor({
            name: `🎉 | SISTEMA DE EVENTOS | ${vEv.name} 👑`,
            iconURL: vEv.logoUrl
        })
        .setThumbnail(vEv.logoUrl)
        .setTitle(`${titleEmojiLeft} ${eventTitleClean.toUpperCase()} ${titleEmojiRight}`)
        .setDescription(finalDescription)
        .setFooter({
            text: `${vEv.name} • Evento Oficial de la Comunidad`,
            iconURL: vEv.logoUrl
        })
        .setTimestamp();

    const embeds = [mainEmbed];

    const imageFiles = Array.isArray(mediaFiles) ? mediaFiles.filter(f => !f.name.endsWith('.mp4') && !f.name.endsWith('.mov')) : [];

    if (imageFiles.length > 0) {
        imageFiles.forEach(f => files.push(f));
        mainEmbed.setImage(`attachment://${imageFiles[0].name}`);

        if (imageFiles.length > 1) {
            for (let i = 1; i < imageFiles.length && i < 10; i++) {
                const extraEmbed = new EmbedBuilder()
                    .setImage(`attachment://${imageFiles[i].name}`);
                embeds.push(extraEmbed);
            }
        }
    } else if (imageAttachment) {
        files.push(imageAttachment);
        mainEmbed.setImage(`attachment://${imageAttachment.name}`);
    } else if (imageUrl && (imageUrl.startsWith('http://') || imageUrl.startsWith('https://'))) {
        mainEmbed.setImage(imageUrl);
    }

    return { embeds, embed: mainEmbed, files, pingText: ping || '@everyone' };
}

// ==========================================
// 4. PROCESAMIENTO DE SOLICITUDES DEL BOT KING
// ==========================================
async function handleWhitelistMessage(message, source = 'DESCONOCIDO') {
    if (!message) return;

    // Si el mensaje es parcial (sucede con messageUpdate de Discord), obtener el mensaje completo con sus embeds
    if (message.partial) {
        try {
            message = await message.fetch();
        } catch (error) {
            console.error('[DEBUG FETCH ERROR]', error);
            return;
        }
    }

    // Si el mensaje viene del propio bot, ignorar
    if (message.author && message.author.id === client.user.id) return;

    // Obtener todo el contenido (texto + todos los embeds y sus campos)
    let fullText = `${message.content || ''}\n`;

    if (message.embeds && message.embeds.length > 0) {
        for (const embed of message.embeds) {
            fullText += `${embed.title || ''}\n${embed.description || ''}\n`;
            if (embed.fields && embed.fields.length > 0) {
                for (const field of embed.fields) {
                    fullText += `${field.name}: ${field.value}\n`;
                }
            }
            if (embed.footer && embed.footer.text) {
                fullText += `${embed.footer.text}\n`;
            }
        }
    }

    if (!fullText.trim()) return;

    // 1. Detectar si es una NUEVA SOLICITUD PENDIENTE (para auditarla con IA)
    const isPendiente = /Nueva Solicitud de (?:📋 )?Whitelist/i.test(fullText) ||
        /Nueva Solicitud/i.test(fullText) ||
        /Whitelist Solicitud Pendiente/i.test(fullText) ||
        /Solicitud Pendiente/i.test(fullText) ||
        /ha enviado una solicitud para (?:📋 )?Whitelist/i.test(fullText) ||
        /Estado[:\s*]+Pendiente/i.test(fullText) ||
        /Decisi[oó]n[:\s*]+Pendiente/i.test(fullText);

    // Si es una solicitud pendiente nueva, ejecutar la auditoría de IA
    if (isPendiente) {
        const cacheKeyPendiente = `${message.id}_PENDIENTE_AUDIT`;
        if (!processedMessages.has(cacheKeyPendiente)) {
            processedMessages.add(cacheKeyPendiente);

            // Extraer solicitante
            let applicantMention = 'Postulante';
            const userMatch = fullText.match(/<@!?(\d{17,20})>\s+ha enviado/i) ||
                fullText.match(/Solicitante[:\s*]+<@!?(\d{17,20})>/i) ||
                fullText.match(/<@!?(\d{17,20})>/);

            if (userMatch) {
                applicantMention = `<@${userMatch[1]}>`;
            } else if (message.mentions && message.mentions.users && message.mentions.users.size > 0) {
                const firstUser = message.mentions.users.find(u => !u.bot && u.id !== client.user.id);
                if (firstUser) applicantMention = `<@${firstUser.id}>`;
            }

            // Extraer texto a auditar (Historia del Personaje y respuestas de rol)
            const sections = [];
            const histMatch = fullText.match(/HISTORIA[^\n\r:]*[:\n\r]+([\s\S]+?)(?=\n\s*(?:🪪|DATOS\s+OOC|🎭|❤️|💀|────────────────|Solicitante|Decisión|hoy\s+a\s+las|$))/i);
            if (histMatch && histMatch[1].trim().length > 10) {
                sections.push(histMatch[1].trim());
            }
            const rolMatch = fullText.match(/(?:¿?QUÉ\s+ES\s+EL\s+ROL\??|DEFINICIÓN\s+DE\s+ROL)[^\n\r:]*[:\n\r]+([\s\S]+?)(?=\n\s*(?:❤️|VALORACIÓN|💀|📖|HISTORIA|🪪|DATOS|────────────────|$))/i);
            if (rolMatch && rolMatch[1].trim().length > 10) {
                sections.push(rolMatch[1].trim());
            }
            const vidaMatch = fullText.match(/VALORACIÓN\s+DE\s+VIDA[^\n\r:]*[:\n\r]+([\s\S]+?)(?=\n\s*(?:💀|VIDA\s+ÚNICA|📖|HISTORIA|🪪|DATOS|────────────────|$))/i);
            if (vidaMatch && vidaMatch[1].trim().length > 10) {
                sections.push(vidaMatch[1].trim());
            }

            let textToAudit = sections.length > 0 ? sections.join('\n\n') : fullText;

            const logoPath = getLogoPath();
            const files = [];
            let iconURL = client.user.displayAvatarURL();
            if (fs.existsSync(logoPath)) {
                files.push(new AttachmentBuilder(logoPath, { name: 'logo.png' }));
                iconURL = 'attachment://logo.png';
            }

            // 1. Enviar mensaje instantáneo de "Analizando Whitelist..."
            const loadingEmbed = new EmbedBuilder()
                .setColor(0x3498DB) // Azul informativo
                .setAuthor({ name: 'AUDITORÍA DE WHITELIST • VALLECAS RP', iconURL })
                .setDescription(
                    `👤 **Solicitante:** ${applicantMention}\n` +
                    `⚙️ **Estado:** \`🔄 Analizando respuestas y narrativa con IA...\`\n` +
                    `⏳ *Consultando modelos de lenguaje y comprobando normativas...*`
                );

            const sentAuditMsg = await message.channel.send({
                embeds: [loadingEmbed],
                files
            }).catch(e => {
                console.error('Error al enviar tarjeta de análisis preliminar:', e);
                return null;
            });

            console.log(`🤖 [AUDITORÍA EN VIVO] Analizando formulario entrante de ${applicantMention}...`);
            const analysis = await analyzeTextForAI(textToAudit);
            const bar = buildProgressBar(analysis.aiScore, 10);

            let embedColor = 0x2ECC71; // Verde
            if (analysis.aiScore >= 75) embedColor = 0xE74C3C; // Rojo
            else if (analysis.aiScore >= 40) embedColor = 0xF1C40F; // Amarillo

            let descText = `👤 **Solicitante:** ${applicantMention}\n` +
                `📊 **Probabilidad IA:** ${analysis.statusEmoji} \`${analysis.aiScore}%\` \`[${bar}]\`\n` +
                `🧠 **Motor Local:** 🤖 \`${analysis.localAiScore}% IA\` • 👤 \`${analysis.localHumanScore}% Humano\`\n` +
                `📄 **Diagnóstico:** ${analysis.statusLabel}`;

            if (analysis.detectedPatterns && analysis.detectedPatterns.length > 0) {
                descText += `\n🔍 **Patrones:** \`${analysis.detectedPatterns.join(' • ')}\``;
            }

            if (analysis.quality && analysis.quality.qualityNotes && analysis.quality.qualityNotes.length > 0) {
                descText += `\n📝 **Revisión Narrativa:** ⚠️ \`${analysis.quality.qualityNotes.join(' • ')}\``;
            }

            const finalAuditEmbed = new EmbedBuilder()
                .setColor(embedColor)
                .setAuthor({ name: 'AUDITORÍA DE WHITELIST • VALLECAS RP', iconURL })
                .setDescription(descText);

            // 2. Editar el mensaje original con el resultado final
            if (sentAuditMsg) {
                await sentAuditMsg.edit({
                    embeds: [finalAuditEmbed]
                }).catch(e => console.error('Error al editar tarjeta de auditoría final:', e));
            }

            // Guardar en el mapa de pendientes para asociar retroalimentación y borrar cuando el Staff decida
            const auditInfo = {
                text: textToAudit,
                aiScore: analysis.aiScore,
                auditMessageId: sentAuditMsg ? sentAuditMsg.id : null,
                channelId: message.channel.id,
                timestamp: Date.now()
            };

            pendingAuditsMap.set(applicantMention, auditInfo);
            pendingAuditsMap.set(message.id, auditInfo);
        }
    }

    // 2. Detectar si la decisión es Aprobada o Denegada (Resultados)
    const isAprobada = /Decisi[oó]n[:\s*]+Aprobada/i.test(fullText) ||
        /Whitelist Solicitud Aprobada/i.test(fullText) ||
        /¡?WHITELIST APROBADA!?/i.test(fullText) ||
        /Solicitud Aprobada/i.test(fullText) ||
        /WL ha sido aprobada/i.test(fullText) ||
        /Tu Whitelist ha sido aprobada/i.test(fullText) ||
        /ha sido Aprobada/i.test(fullText) ||
        /Aprobada/i.test(fullText) ||
        /Estado[:\s*]+Aprobad[ao]/i.test(fullText);

    const isDenegada = /Decisi[oó]n[:\s*]+Denegada/i.test(fullText) ||
        /Whitelist Solicitud Denegada/i.test(fullText) ||
        /¡?WHITELIST DENEGADA!?/i.test(fullText) ||
        /Solicitud Denegada/i.test(fullText) ||
        /WL ha sido denegada/i.test(fullText) ||
        /Tu Whitelist ha sido denegada/i.test(fullText) ||
        /ha sido Denegada/i.test(fullText) ||
        /Denegada/i.test(fullText) ||
        /Estado[:\s*]+Denegad[ao]/i.test(fullText);

    if (!isAprobada && !isDenegada) {
        return;
    }

    console.log(`✅ [DEBUG] Decisión identificada: ${isAprobada ? 'APROBADA' : 'DENEGADA'}`);

    const decisionType = isAprobada ? 'APROBADA' : 'DENEGADA';

    // 2. Extraer el solicitante (El usuario de Discord)
    let userMention = null;

    // A) Patrón exacto de King: "La solicitud de Whitelist de ... ha sido Aprobada/Denegada"
    const kingResponseMatch = fullText.match(/La solicitud de (?:📋 )?Whitelist de ([^\n\r]+?) ha sido (?:Aprobada|Denegada)/i);
    if (kingResponseMatch) {
        const rawUser = kingResponseMatch[1].trim();
        // Extraer mención si hay <@123...> o @nombre
        const idMatch = rawUser.match(/<@!?(\d{17,20})>/);
        if (idMatch) {
            userMention = `<@${idMatch[1]}>`;
        } else {
            const cleanName = rawUser.replace(/^[^\w@]+/, '').trim();
            userMention = cleanName.startsWith('@') ? cleanName : `@${cleanName}`;
        }
    }

    // B) Si el mensaje tiene menciones directas
    if (!userMention && message.mentions && message.mentions.users && message.mentions.users.size > 0) {
        const realUser = message.mentions.users.find(u => !u.bot && u.id !== client.user.id);
        if (realUser) {
            userMention = `<@${realUser.id}>`;
        }
    }

    // C) Buscar si en el texto hay una mención con ID de Discord <@1234567890...>
    if (!userMention) {
        const mentionMatch = fullText.match(/<@!?(\d{17,20})>/);
        if (mentionMatch) {
            userMention = `<@${mentionMatch[1]}>`;
        }
    }

    // D) Si viene en formato Solicitante: ...
    if (!userMention) {
        const solicitanteMatch = fullText.match(/Solicitante[:\s*]+@?([^\n\r]+)/i) ||
            fullText.match(/@([^\s\n]+)\s+ha enviado/i);
        if (solicitanteMatch) {
            userMention = `@${solicitanteMatch[1].trim()}`;
        } else {
            userMention = 'Postulante';
        }
    }

    // 🛡️ COMPROBACIÓN Y RESERVA SÍNCRONA INSTANTÁNEA (ANTI-CARRERA)
    const normUser = normalizeUserKey(userMention);
    const userDecisionKey = `${normUser}_${decisionType}`;
    const cacheKey = `${message.id}_${decisionType}`;

    // Si este mensaje concreto de Discord ya se procesó, ignorar
    if (processedMessages.has(cacheKey)) {
        return;
    }

    // Si se acaba de notificar a este mismo usuario en los últimos 15 segundos, evitar el evento gemelo
    const lastDecisionTime = recentWlDecisionsSet.get(userDecisionKey);
    if (lastDecisionTime && (Date.now() - lastDecisionTime) < 15 * 1000) {
        console.log(`ℹ️ [WL ANTI-DUPLICADO] Notificación (${decisionType}) para ${userMention} ignorada por ser evento gemelo simultáneo (${Math.round((Date.now() - lastDecisionTime)/1000)}s).`);
        processedMessages.add(cacheKey);
        return;
    }

    // RESERVA INMEDIATA: Bloquear este mensaje específico y fijar la marca temporal de 15 segundos
    processedMessages.add(cacheKey);
    recentWlDecisionsSet.set(userDecisionKey, Date.now());

    // 3. Extraer el Staff que tomó la decisión (Decidido Por o Autor del mensaje si es Staff)
    let staffName = 'Equipo de Staff';
    const staffMatch = fullText.match(/Decidido Por[:\s*]+([^\n\r]+)/i);
    if (staffMatch) {
        staffName = staffMatch[1].trim();
    } else if (message.author && !message.author.bot) {
        staffName = `<@${message.author.id}>`;
    }

    // Retroalimentar el motor de IA con la decisión real del Staff
    registerFeedbackOutcome(userMention, decisionType, fullText);

    // 4. ELIMINAR AUTOMÁTICAMENTE LA TARJETA DE AUDITORÍA DE IA AL RESOLVERSE LA WL
    try {
        const pendingData = pendingAuditsMap.get(userMention) || pendingAuditsMap.get(message.id);
        if (pendingData && pendingData.auditMessageId) {
            const auditChan = await client.channels.fetch(pendingData.channelId || message.channel.id).catch(() => null);
            if (auditChan) {
                const msgToDelete = await auditChan.messages.fetch(pendingData.auditMessageId).catch(() => null);
                if (msgToDelete) {
                    await msgToDelete.delete().catch(() => { });
                    console.log(`🗑️ [AUDITORÍA LIMPIA] Tarjeta de auditoría eliminada tras la decisión (${decisionType}) de ${userMention}.`);
                }
            }
            pendingAuditsMap.delete(userMention);
            pendingAuditsMap.delete(message.id);
        } else {
            // Si no estaba en el mapa directo, buscar en los últimos mensajes del canal el embed de auditoría de este usuario
            const recentMsgs = await message.channel.messages.fetch({ limit: 10 }).catch(() => null);
            if (recentMsgs) {
                for (const [, rMsg] of recentMsgs) {
                    if (rMsg.author.id === client.user.id && rMsg.embeds.length > 0) {
                        const embedAuthor = rMsg.embeds[0].author?.name || '';
                        const embedDesc = rMsg.embeds[0].description || '';
                        if (embedAuthor.includes('AUDITORÍA') && (embedDesc.includes(userMention) || embedDesc.includes(message.id))) {
                            await rMsg.delete().catch(() => { });
                            console.log(`🗑️ [AUDITORÍA LIMPIA] Tarjeta de auditoría previa encontrada y eliminada.`);
                            break;
                        }
                    }
                }
            }
        }
    } catch (cleanErr) {
        console.error('Error al limpiar mensaje de auditoría:', cleanErr);
    }

    // 5. Enviar notificación usando la función reutilizable con protección estricta anti-duplicados
    try {
        if (isAprobada) {
            await sendApprovedNotification({ userMention, staffName });
        } else if (isDenegada) {
            await sendDeniedNotification({ userMention, staffName });
        }
    } catch (error) {
        console.error('Error al enviar la notificación al canal de resultados:', error);
    }
}

// ==========================================
// 5. EVENTOS DE MENSAJES Y COMANDOS MANUALES
// ==========================================

client.on('messageCreate', async (message) => {
    // Si el mensaje es enviado por un usuario real (Staff / Admin)
    if (!message.author.bot) {
        if (message.content && message.content.startsWith('!')) {
            console.log(`💬 [COMANDO RECIBIDO] "${message.content}" de ${message.author.tag} (${message.author.id}) en #${message.channel.name || message.channel.id}`);
        }

        const isCmdMessage = message.content && message.content.startsWith('!');

        // Comprobar si este Staff tiene una sanción pendiente de subir captura (solo si no es un comando con '!')
        if (!isCmdMessage && pendingSancionesAwaitingImage.has(message.author.id)) {
            const pending = pendingSancionesAwaitingImage.get(message.author.id);
            console.log(`\n🚨 [SANCIÓN PENDIENTE] Mensaje recibido de Staff ${message.author.tag} (${message.author.id})`);
            console.log(`   -> Adjuntos detectados: ${message.attachments.size} | Contenido de texto: "${message.content}"`);

            if (Date.now() < pending.expiresAt) {
                const attachments = Array.from(message.attachments.values());
                let imgUrl = null;
                let videoUrl = null;

                // Detectar si el texto contiene enlaces de vídeo (Medal, YouTube, Streamable, etc.)
                const videoLinkMatch = message.content.match(/https?:\/\/(?:www\.)?(?:medal\.tv|youtube\.com|youtu\.be|streamable\.com|twitch\.tv|kick\.com|tiktok\.com)\S+/i);
                if (videoLinkMatch) {
                    videoUrl = videoLinkMatch[0];
                    console.log(`   -> 🎥 Enlace de vídeo/clip detectado: ${videoUrl}`);
                } else if (message.content.match(/^https?:\/\/\S+/i)) {
                    imgUrl = message.content.trim();
                    console.log(`   -> 🔗 Captura detectada desde enlace web: ${imgUrl}`);
                }

                const isNoPhoto = message.content.toLowerCase().includes('sin foto') || message.content.toLowerCase().includes('nofoto');

                // Si mandó archivos, enlaces o escribió 'sin foto'
                if (attachments.length > 0 || imgUrl || videoUrl || isNoPhoto) {
                    const mediaFiles = [];
                    for (let i = 0; i < attachments.length; i++) {
                        const att = attachments[i];
                        const isVideo = att.name.endsWith('.mp4') || att.name.endsWith('.mov') || att.name.endsWith('.webm') || att.name.endsWith('.mkv') || att.name.endsWith('.avi');
                        const isLarge = (att.size || 0) > 24 * 1024 * 1024; // > 24MB

                        // Si es un vídeo de más de 25MB (Discord no deja al bot re-subirlo como bot), guardar su URL directa de Discord
                        if (isVideo && isLarge) {
                            videoUrl = att.url;
                            console.log(`   -> 🎥 Vídeo pesado detectado (${(att.size / (1024 * 1024)).toFixed(2)} MB). Se mantendrá enlace directo a Discord CDN: ${videoUrl}`);
                            continue;
                        }

                        try {
                            console.log(`   -> 📥 Descargando adjunto ${i + 1}/${attachments.length}: ${att.name} (${(att.size / (1024 * 1024)).toFixed(2)} MB)...`);
                            const res = await fetch(att.url);
                            if (res.ok) {
                                const arrayBuffer = await res.arrayBuffer();
                                const buffer = Buffer.from(arrayBuffer);
                                const ext = path.extname(att.name) || '.png';
                                const safeName = `prueba_${i + 1}${ext}`;
                                mediaFiles.push(new AttachmentBuilder(buffer, { name: safeName }));
                                console.log(`      ✅ Adjunto #${i + 1} (${safeName}) cargado en memoria (${buffer.length} bytes).`);
                            } else {
                                console.error(`      ❌ Error HTTP al descargar ${att.url}: ${res.status}`);
                            }
                        } catch (e) {
                            console.error(`      ❌ Error al descargar adjunto ${i + 1} (${att.name}):`, e.message);
                        }
                    }

                    pendingSancionesAwaitingImage.delete(message.author.id);

                    const sancionObj = {
                        id: pending.id,
                        reporterId: pending.reporterId,
                        reporterTag: pending.reporterTag,
                        targetId: pending.targetId,
                        targetTag: pending.targetTag,
                        reason: pending.reason,
                        punishment: pending.punishment,
                        involvedStaff: pending.involvedStaff || `<@${pending.reporterId}>`,
                        imageUrl: imgUrl,
                        mediaFiles,
                        videoUrl,
                        channelId: message.channel.id,
                        guildId: message.guild?.id
                    };

                    await saveSancionRecord(sancionObj);

                    const { embeds, embed, files, videoFiles } = buildSancionCardEmbed(sancionObj);
                    const gCfgSanMsg = guildManager.getGuildConfig(message.guild?.id);
                    const targetChannelId = (gCfgSanMsg.CHANNEL_SANCIONES_ID && gCfgSanMsg.CHANNEL_SANCIONES_ID.trim()) ? gCfgSanMsg.CHANNEL_SANCIONES_ID.trim() : message.channel.id;
                    let targetChannel = message.guild.channels.cache.get(targetChannelId) ||
                        await client.channels.fetch(targetChannelId).catch(err => {
                            console.error(`⚠️ [SANCIONES] No se pudo obtener el canal #${targetChannelId}:`, err.message);
                            return null;
                        });

                    if (!targetChannel) targetChannel = message.channel;

                    console.log(`\n📢 [SANCIONES DESTINO] Publicando expediente #${pending.id} en canal: #${targetChannel.name} (${targetChannel.id}) [Configurado: ${botConfig.CHANNEL_SANCIONES_ID}]`);

                    let sentMessage = null;
                    if (targetChannel) {
                        try {
                            console.log(`   -> 🚀 Enviando contenedor oficial a #${targetChannel.name}...`);
                            sentMessage = await targetChannel.send({ embeds: embeds || [embed], files });
                            if (sentMessage && sentMessage.id) {
                                console.log(`✅ [SANCIÓN PUBLICADA] Expediente #${pending.id} enviado con éxito (Msg ID: ${sentMessage.id}) a #${targetChannel.name}.\n`);
                            }

                            // Si se adjuntaron vídeos de prueba, enviar primero el contenedor del título y luego el vídeo para que quede por encima
                            if (Array.isArray(videoFiles) && videoFiles.length > 0) {
                                console.log(`   -> 🎬 Reenviando ${videoFiles.length} vídeo(s) de prueba bajo el contenedor...`);
                                const videoEmbed = new EmbedBuilder()
                                    .setColor(0xE74C3C)
                                    .setDescription(
                                        `🎥 **Grabación de Prueba:**\n` +
                                        `> 📁 Vídeo de prueba adjunto correspondiente al **Expediente #${pending.id}**.`
                                    );

                                // 1. Enviar el contenedor de título primero
                                await targetChannel.send({
                                    embeds: [videoEmbed]
                                }).catch(e => console.error('Error al enviar contenedor de vídeo:', e));

                                // 2. Enviar el reproductor de vídeo justo debajo
                                await targetChannel.send({
                                    files: videoFiles
                                }).catch(e => console.error('Error al reenviar vídeo adjunto:', e));
                            }
                        } catch (sendErr) {
                            console.error(`❌ [ERROR ENVIAR SANCIÓN A DISCORD]:`, sendErr);
                            if (sendErr.code === 40005 || sendErr.message?.includes('Entity too large') || sendErr.message?.includes('Payload Too Large')) {
                                console.warn('⚠️ Archivos demasiado grandes para Discord. Enviando expediente con fotos y enlace...');
                                const fallbackEmbed = embeds[0];
                                sentMessage = await targetChannel.send({ embeds: [fallbackEmbed] }).catch(() => null);
                            }
                        }
                    }

                    // Borrar el mensaje original del Staff ÚNICAMENTE cuando el contenedor y el vídeo ya han sido entregados al 100%
                    if (sentMessage && sentMessage.id) {
                        if (!videoUrl || !videoUrl.includes('cdn.discordapp.com')) {
                            await message.delete().catch(() => { });
                        }
                    }

                    return;
                } else {
                    console.log('   ⚠️ El mensaje del staff no contenía una imagen válida ni "sin foto". Sigue esperando...');
                }
            } else {
                console.log('   ⏰ El tiempo de espera de 60s expiró para esta sanción.');
                pendingSancionesAwaitingImage.delete(message.author.id);
            }
        }

        // Comprobar si este Staff tiene un evento pendiente de subir cartel / flyer (solo si no es un comando con '!')
        if (!isCmdMessage && pendingEventosAwaitingImage.has(message.author.id)) {
            const pending = pendingEventosAwaitingImage.get(message.author.id);
            console.log(`\n🎉 [EVENTO PENDIENTE] Mensaje recibido de Staff ${message.author.tag} (${message.author.id})`);
            console.log(`   -> Adjuntos detectados: ${message.attachments.size} | Contenido de texto: "${message.content}"`);

            if (Date.now() < pending.expiresAt) {
                const attachments = Array.from(message.attachments.values());
                let imgUrl = null;

                if (message.content.match(/^https?:\/\/\S+/i)) {
                    imgUrl = message.content.trim();
                    console.log(`   -> 🔗 Flyer/Cartel detectado desde enlace web: ${imgUrl}`);
                }

                const isNoPhoto = message.content.toLowerCase().includes('sin foto') || message.content.toLowerCase().includes('nofoto') || message.content.toLowerCase().includes('sin cartel');

                if (attachments.length > 0 || imgUrl || isNoPhoto) {
                    const mediaFiles = [];
                    for (let i = 0; i < attachments.length; i++) {
                        const att = attachments[i];
                        try {
                            console.log(`   -> 📥 Descargando flyer ${i + 1}/${attachments.length}: ${att.name}...`);
                            const res = await fetch(att.url);
                            if (res.ok) {
                                const arrayBuffer = await res.arrayBuffer();
                                const buffer = Buffer.from(arrayBuffer);
                                const ext = path.extname(att.name) || '.png';
                                const safeName = `evento_${i + 1}${ext}`;
                                mediaFiles.push(new AttachmentBuilder(buffer, { name: safeName }));
                                console.log(`      ✅ Flyer #${i + 1} (${safeName}) cargado en memoria (${buffer.length} bytes).`);
                            }
                        } catch (e) {
                            console.error(`      ❌ Error al descargar adjunto de evento ${i + 1} (${att.name}):`, e.message);
                        }
                    }

                    pendingEventosAwaitingImage.delete(message.author.id);

                    const eventoObj = {
                        id: pending.id,
                        reporterId: pending.reporterId,
                        reporterTag: pending.reporterTag,
                        title: pending.title,
                        description: pending.description,
                        hora: pending.hora,
                        lugar: pending.lugar,
                        organiza: pending.organiza,
                        ping: pending.ping || '@everyone',
                        imageUrl: imgUrl,
                        mediaFiles,
                        channelId: message.channel.id,
                        guildId: message.guild?.id
                    };

                    await saveEventoRecord(eventoObj);

                    const { embeds, embed, files, pingText } = buildEventoCardEmbed(eventoObj);
                    const gCfgEvMsg = guildManager.getGuildConfig(message.guild?.id);
                    const primaryChanId = (gCfgEvMsg.CHANNEL_EVENTOS_ID && gCfgEvMsg.CHANNEL_EVENTOS_ID.trim()) ? gCfgEvMsg.CHANNEL_EVENTOS_ID.trim() : message.channel.id;
                    const secondaryChanId = (gCfgEvMsg.CHANNEL_EVENTOS_2_ID && gCfgEvMsg.CHANNEL_EVENTOS_2_ID.trim()) ? gCfgEvMsg.CHANNEL_EVENTOS_2_ID.trim() : null;

                    const targetChannels = [];
                    const primaryChan = message.guild.channels.cache.get(primaryChanId) || await client.channels.fetch(primaryChanId).catch(() => null);
                    if (primaryChan) targetChannels.push(primaryChan);
                    else targetChannels.push(message.channel);

                    if (secondaryChanId && secondaryChanId !== primaryChanId) {
                        const secChan = message.guild.channels.cache.get(secondaryChanId) || await client.channels.fetch(secondaryChanId).catch(() => null);
                        if (secChan) targetChannels.push(secChan);
                    }

                    console.log(`\n📢 [EVENTOS DESTINO] Publicando evento #${pending.id} en ${targetChannels.length} canal(es): ${targetChannels.map(c => `#${c.name}`).join(', ')}`);

                    let sentMessage = null;
                    for (const chan of targetChannels) {
                        try {
                            const sm = await chan.send({ content: pingText || '@everyone', embeds: embeds || [embed], files });
                            if (sm && sm.id) {
                                sentMessage = sm;
                                console.log(`✅ [EVENTO PUBLICADO] Evento #${pending.id} anunciado con éxito en #${chan.name} (${chan.id}).`);
                            }
                        } catch (sendErr) {
                            console.error(`❌ [ERROR ENVIAR EVENTO A DISCORD EN #${chan.name}]:`, sendErr);
                        }
                    }

                    if (sentMessage && sentMessage.id) {
                        await message.delete().catch(() => { });
                    }

                    return;
                } else {
                    console.log('   ⚠️ El mensaje del staff no contenía una imagen válida ni "sin foto". Sigue esperando...');
                }
            } else {
                console.log('   ⏰ El tiempo de espera de 60s expiró para este evento.');
                pendingEventosAwaitingImage.delete(message.author.id);
            }
        }

        const content = message.content.trim();
        const args = content.split(/\s+/);
        const command = args[0].toLowerCase();

        // ----------------------------------------------------
        // COMANDO DE AYUDA DINÁMICO POR ROL: !ayuda / !comandos / !help / !wl-ayuda
        // ----------------------------------------------------
        // ----------------------------------------------------
        // COMANDO DE AYUDA DINÁMICO POR ROL: !ayuda / !comandos / !help / !wl-ayuda
        // ----------------------------------------------------
        if (['!ayuda', '!comandos', '!help', '!wl-ayuda', '!wl-comandos', '!comandos-wl'].includes(command)) {
            console.log(`\n========================================`);
            console.log(`🚀 [EJECUTANDO AYUDA] Iniciando comando "${command}" por ${message.author.tag} (${message.author.id})`);
            console.log(`   -> Canal: #${message.channel.name || 'DM'} (${message.channel.id})`);
            console.log(`   -> ¿Es Owner?: ${isBotOwner(message.author.id)}`);
            try {
                // Borrar el mensaje del usuario que invocó el comando sin bloquear
                message.delete().then(() => {
                    console.log(`   -> 🗑️ Mensaje del comando borrado con éxito.`);
                }).catch((delErr) => {
                    console.warn(`   -> ⚠️ No se pudo borrar el mensaje del comando (${delErr.message}). (Falta permiso ManageMessages)`);
                });

                const isOwner = isBotOwner(message.author.id);
                const logoPath = getLogoPath();
                const hasLogo = fs.existsSync(logoPath);
                console.log(`   -> 🖼️ Archivo logo.png existe: ${hasLogo}`);

                const files = [];
                if (hasLogo) {
                    try {
                        files.push(new AttachmentBuilder(logoPath, { name: 'logo.png' }));
                    } catch (e) {
                        console.warn('   -> ⚠️ No se pudo cargar el logo local:', e.message);
                    }
                }

                const vHelp = guildManager.resolveGuildVisuals(message.guild?.id);
                files.length = 0;
                files.push(...vHelp.files);
                const iconUrl = vHelp.logoUrl || (client.user ? client.user.displayAvatarURL() : null);

                let helpEmbed = new EmbedBuilder()
                    .setColor(vHelp.color)
                    .setFooter({ text: `${vHelp.name} • Este mensaje se auto-eliminará automáticamente en 30 segundos` })
                    .setTimestamp();

                if (iconUrl) {
                    helpEmbed.setAuthor({
                        name: isOwner ? `GUÍA DE COMANDOS DEL PROPIETARIO • ${vHelp.name}` : `GUÍA DE COMANDOS PARA EL EQUIPO DE STAFF • ${vHelp.name}`,
                        iconURL: iconUrl
                    });
                    helpEmbed.setThumbnail(iconUrl);
                } else {
                    helpEmbed.setAuthor({
                        name: isOwner ? `GUÍA DE COMANDOS DEL PROPIETARIO • ${vHelp.name}` : `GUÍA DE COMANDOS PARA EL EQUIPO DE STAFF • ${vHelp.name}`
                    });
                }

                if (isOwner) {
                    // ==========================
                    // VISTA COMPLETA DEL OWNER
                    // ==========================
                    helpEmbed.setTitle('👑 Centro de Control y Todos los Comandos del Bot')
                        .setDescription(
                            `Hola <@${message.author.id}>, como **Owner** del servidor tienes acceso total a todos los comandos, paneles y configuraciones del bot.\n\n` +
                            `📌 **PANELES Y MENÚS INTERACTIVOS (Exclusivos Owner):**\n` +
                            `> 🌟 \`!panel-valoracion\` → Publica el botón para valorar al Staff *(Canal: \`!setcanal valoracionpanel\`)*\n` +
                            `> 🏆 \`!panel-tops\` o \`!tops\` → Publica el ranking de mejores valoraciones en tiempo real\n` +
                            `> 📋 \`!panel-plantillas\` → Publica el panel selector de plantillas de postulación\n` +
                            `> ⚖️ \`!panel-sanciones\` → Publica el panel con el botón para emitir sanciones *(Canal: \`!setcanal panelsanciones\`)*\n` +
                            `> 🎉 \`!panel-eventos\` → Publica el panel con el botón para crear eventos *(Canal: \`!setcanal paneleventos\`)*\n` +
                            `> 🧠 \`!panel-consultas\` → Publica el panel permanente de información en el canal de consultas\n` +
                            `> 🟣 \`!panel-stream\` → Publica el panel con el botón de notificar directos *(Canal: \`!setcanal streampanel\`)*\n` +
                            `> 📊 \`!panel-estado\` → Publica el panel auto-actualizable de jugadores de FiveM *(Canal: \`!setcanal status\`)*\n\n` +
                            `⚙️ **GESTIÓN DEL SISTEMA DE VALORACIONES (Exclusivo Owner):**\n` +
                            `> ➕ \`!addstaff @usuario\` → Añade un miembro al menú desplegable de valoraciones\n` +
                            `> ➖ \`!delstaff @usuario\` → Retira a un miembro del menú desplegable\n` +
                            `> 🛡️ \`!staffs\` o \`!stafflist\` → Consulta la lista interna de staffs configurados\n` +
                            `> 🗑️ \`!delvaloracion @usuario\` → Purga y reinicia las estadísticas de un staff\n` +
                            `> 🔄 \`!sync-valoraciones\` → Escanea el canal y sincroniza el Top al instante\n\n` +
                            `👑 **CONFIGURACIÓN DEL SISTEMA & CANALES (Exclusivo Owner):**\n` +
                            `> 🛠️ \`!admin\` o \`!config\` → Abre el panel maestro con el estado de todos los canales\n` +
                            `> 📍 \`!setcanal <tipo> <#canal|ID>\` → Vincula cualquier canal al bot\n` +
                            `> 🛡️ \`!setrol <staff|streamer> <@rol|ID>\` → Configura los roles del bot\n` +
                            `> 📡 \`!setip <ip:puerto>\` → Cambia la IP y puerto de consulta FiveM\n` +
                            `> 🔗 \`!setcfx <codigo>\` → Cambia el código de conexión CFX\n` +
                            `> 🔄 \`!reiniciar-paneles\` → Fuerza el reenvío de todos los paneles automáticos\n\n` +
                            `📝 **COMANDOS DE GESTIÓN & STAFF:**\n` +
                            `> ✅ \`!aprobar @usuario\` → Envía el anuncio oficial de Whitelist Aprobada\n` +
                            `> ❌ \`!denegar @usuario\` → Envía el anuncio oficial de Whitelist Denegada\n` +
                            `> 📨 \`!enviar <#ticket|ID>\` → Envía la plantilla seleccionada al ticket del usuario\n` +
                            `> 🚨 \`!sancionar @usuario <Sanción> <Motivo>\` → Registra una sanción oficial\n` +
                            `> 📂 \`!sanciones @usuario\` → Consulta el historial disciplinario de un ciudadano\n` +
                            `> 📢 \`!evento <Título> | <Hora> | <Lugar> | <Organiza> | <Desc>\` → Anuncia un evento oficial\n` +
                            `> 🟣 \`!addstreamer @usuario <link>\` → Registra a un streamer oficial\n` +
                            `> 🔴 \`!stream @usuario <link> [título]\` → Emite el aviso de directo\n` +
                            `> 🗑️ \`!borrar [cantidad]\` → Limpia mensajes recientes del chat\n` +
                            `> 🌐 \`!estado\` o \`!status\` → Comprueba el estado del servidor FiveM\n` +
                            `> 🎙️ \`!entrevista @usuario\` → Realiza la auditoría de Whitelist Oral por voz con IA\n` +
                            `> 🤖 \`!test-ia <texto>\` → Comprueba la probabilidad de IA de un texto`
                        );
                } else {
                    // ==========================
                    // VISTA DE STAFF
                    // ==========================
                    helpEmbed.setTitle('🛡️ Comandos Disponibles para Miembros de Staff')
                        .setDescription(
                            `Hola <@${message.author.id}>, estos son los comandos que tienes autorizados para el soporte y moderación:\n\n` +
                            `📋 **GESTIÓN DE WHITELIST:**\n` +
                            `> ✅ \`!aprobar @usuario\` o \`!aprobado @usuario\` → Envía el anuncio oficial de Whitelist Aprobada *(Canal: Aprobados)*\n` +
                            `> ❌ \`!denegar @usuario\` o \`!denegado @usuario\` → Envía el anuncio oficial de Whitelist Denegada *(Canal: Denegados)*\n` +
                            `> 🎙️ \`!entrevista @usuario\` → Inicia la evaluación de Whitelist Oral con transcripción y ficha por IA\n\n` +
                            `📑 **PLANTILLAS EN TICKETS:**\n` +
                            `> 📨 \`!enviar <#ticket|ID>\` → Envía al ticket especificado la última plantilla que generaste en el panel\n\n` +
                            `🚨 **SANCIONES Y MODERACIÓN:**\n` +
                            `> ⚖️ \`!sancionar @usuario <Sanción> <Motivo>\` → Publica una sanción oficial *(Adjunta foto si la tienes)*\n` +
                            `> 📂 \`!sanciones @usuario\` → Consulta el expediente e historial de sanciones de un usuario\n` +
                            `> 🗑️ \`!borrar [cantidad]\` → Borra mensajes de forma limpia en el canal actual\n\n` +
                            `🎉 **EVENTOS:**\n` +
                            `> 📢 \`!evento <Título> | <Hora> | <Lugar> | <Organiza> | <Descripción>\` → Publica el anuncio oficial de un evento con flyer\n\n` +
                            `🟣 **CREADORES DE CONTENIDO / STREAMERS:**\n` +
                            `> ➕ \`!addstreamer @usuario <enlace>\` → Da de alta un streamer en la base de datos\n` +
                            `> 🔴 \`!stream @usuario <enlace> [título]\` → Publica el aviso de directo manualmente\n\n` +
                            `🌐 **INFORMACIÓN Y AUDITORÍA:**\n` +
                            `> 📊 \`!estado\` o \`!status\` → Consulta jugadores online y ping de FiveM\n` +
                            `> 🤖 \`!test-ia <texto>\` → Analiza un formulario para verificar si fue redactado por ChatGPT`
                        );
                }

                console.log(`   -> 📤 Intentando enviar Embed al canal #${message.channel.name || message.channel.id}...`);
                let helpMsg = null;
                try {
                    helpMsg = await message.channel.send({ embeds: [helpEmbed], files });
                    console.log(`   -> ✅ Embed enviado con archivos adjuntos (ID: ${helpMsg.id}).`);
                } catch (sendErr) {
                    console.error(`   -> ⚠️ Falló con archivos (${sendErr.message}). Reintentando solo Embed plano...`);
                    helpMsg = await message.channel.send({ embeds: [helpEmbed] }).catch((e) => {
                        console.error(`   -> ❌ Falló el reintento de Embed plano (${e.message}). Enviando texto de emergencia...`);
                        return null;
                    });
                }

                if (!helpMsg) {
                    helpMsg = await message.channel.send(`📋 **GUÍA DE COMANDOS:** Puedes usar \`!aprobar\`, \`!denegar\`, \`!sancionar\`, \`!evento\`, \`!stream\`, \`!estado\`.`).catch(e => {
                        console.error(`   -> 🔥 ERROR CRÍTICO DISCORD (No se pudo enviar nada):`, e.message);
                        return null;
                    });
                }

                if (helpMsg && helpMsg.id) {
                    console.log(`✅ [AYUDA ENVIADA CON ÉXITO] ID: ${helpMsg.id} en #${message.channel.name}`);
                    setTimeout(() => {
                        helpMsg.delete().then(() => {
                            console.log(`🗑️ [AYUDA AUTO-BORRADA] Mensaje temporal de ayuda eliminado tras 30s.`);
                        }).catch(() => { });
                    }, 30000); // Se borra automáticamente a los 30 segundos
                }
            } catch (err) {
                console.error('❌ [ERROR INESPERADO EN COMANDO !AYUDA]:', err);
            }
            console.log(`========================================\n`);
            return;
        }

        // ----------------------------------------------------
        // COMANDO MANUAL: !aprobar @usuario / !aprobado @usuario
        // ----------------------------------------------------
        if (['!aprobar', '!aprobado', '!wl-aprobar', '!wlaprobar'].includes(command)) {
            let targetMention = null;

            // 1. Buscar mención directa
            const mentionedUser = message.mentions.users.find(u => u.id !== client.user.id);
            if (mentionedUser) {
                targetMention = `<@${mentionedUser.id}>`;
            } else if (args[1]) {
                // 2. Comprobar si se pasó una ID o texto
                const idMatch = args[1].match(/^<@!?(\d{17,20})>$/) || args[1].match(/^(\d{17,20})$/);
                if (idMatch) {
                    targetMention = `<@${idMatch[1]}>`;
                } else {
                    targetMention = args.slice(1).join(' ');
                }
            }

            if (!targetMention) {
                return message.reply({
                    content: `❌ **Uso incorrecto:** Debes mencionar a un usuario o poner su ID.\n📌 *Ejemplo:* \`!aprobar @usuario\` o \`!aprobar 123456789012345678\``
                });
            }

            const staffMention = `<@${message.author.id}>`;

            try {
                await sendApprovedNotification({
                    userMention: targetMention,
                    staffName: staffMention
                });

                // Solo reaccionar para confirmar internamente sin enviar mensajes extra en el chat
                await message.react('✅').catch(() => { });
                return;
            } catch (err) {
                console.error('Error al enviar la WL Aprobada manualmente:', err);
                return;
            }
        }

        // ----------------------------------------------------
        // COMANDO MANUAL: !denegar @usuario / !denegado @usuario
        // ----------------------------------------------------
        if (['!denegar', '!denegado', '!wl-denegar', '!wldenegar'].includes(command)) {
            let targetMention = null;

            // 1. Buscar mención directa
            const mentionedUser = message.mentions.users.find(u => u.id !== client.user.id);
            if (mentionedUser) {
                targetMention = `<@${mentionedUser.id}>`;
            } else if (args[1]) {
                // 2. Comprobar si se pasó una ID o texto
                const idMatch = args[1].match(/^<@!?(\d{17,20})>$/) || args[1].match(/^(\d{17,20})$/);
                if (idMatch) {
                    targetMention = `<@${idMatch[1]}>`;
                } else {
                    targetMention = args.slice(1).join(' ');
                }
            }

            if (!targetMention) {
                return;
            }

            const staffMention = `<@${message.author.id}>`;

            try {
                await sendDeniedNotification({
                    userMention: targetMention,
                    staffName: staffMention
                });

                // Solo reaccionar para confirmar internamente sin enviar mensajes extra en el chat
                await message.react('❌').catch(() => { });
                return;
            } catch (err) {
                console.error('Error al enviar la WL Denegada manualmente:', err);
                return;
            }
        }

        // ----------------------------------------------------
        // COMANDO EXCLUSIVO DEL CREADOR: !clear (Elimina TODOS los mensajes del bot en cualquier canal)
        // ----------------------------------------------------
        if (command === '!clear') {
            if (!isBotOwner(message.author.id)) {
                return sendDeniedAccessMessage(message);
            }
            await message.delete().catch(() => { });
            try {
                const maxBotToDelete = parseInt(args[1], 10);
                const limitCount = (!isNaN(maxBotToDelete) && maxBotToDelete > 0) ? maxBotToDelete : Infinity;
                const botMsgs = [];
                let lastId = undefined;

                // Escanear hasta 500 mensajes del canal para localizar TODOS los del bot
                for (let batch = 0; batch < 5; batch++) {
                    const fetched = await message.channel.messages.fetch({
                        limit: 100,
                        ...(lastId ? { before: lastId } : {})
                    }).catch(() => null);
                    if (!fetched || fetched.size === 0) break;

                    for (const m of fetched.values()) {
                        if (m.author?.id === client.user.id) {
                            botMsgs.push(m);
                            if (botMsgs.length >= limitCount) break;
                        }
                    }
                    if (botMsgs.length >= limitCount || fetched.size < 100) break;
                    lastId = fetched.last().id;
                }

                const fourteenDaysAgo = Date.now() - 14 * 24 * 60 * 60 * 1000;
                const recentMsgs = botMsgs.filter(m => m.createdTimestamp > fourteenDaysAgo);
                const oldMsgs = botMsgs.filter(m => m.createdTimestamp <= fourteenDaysAgo);
                let deletedTotal = 0;

                // Borrar en bloque los recientes (<14 días) en tandas de 100
                for (let i = 0; i < recentMsgs.length; i += 100) {
                    const chunk = recentMsgs.slice(i, i + 100);
                    if (chunk.length === 1) {
                        const ok = await chunk[0].delete().then(() => true).catch(() => false);
                        if (ok) deletedTotal += 1;
                    } else if (chunk.length > 1) {
                        const res = await message.channel.bulkDelete(chunk, true).catch(() => null);
                        if (res) {
                            deletedTotal += res.size;
                        } else {
                            for (const m of chunk) {
                                const ok = await m.delete().then(() => true).catch(() => false);
                                if (ok) deletedTotal += 1;
                            }
                        }
                    }
                }

                // Borrar individualmente los antiguos (>14 días)
                for (const m of oldMsgs) {
                    const ok = await m.delete().then(() => true).catch(() => false);
                    if (ok) deletedTotal += 1;
                }

                const vClr = guildManager.resolveGuildVisuals(message.guild?.id);
                const clrIcon = (vClr.config?.LOGO_URL && /^https?:\/\//i.test(vClr.config.LOGO_URL))
                    ? vClr.config.LOGO_URL.trim()
                    : (message.guild?.iconURL?.({ size: 256, extension: 'png' }) || client.user.displayAvatarURL());
                const clrEmbed = new EmbedBuilder()
                    .setColor(vClr.color)
                    .setAuthor({ name: `LIMPIEZA DEL BOT | ${vClr.name}`, iconURL: clrIcon })
                    .setDescription(`🧹┃Se han eliminado **${deletedTotal}** mensaje(s) del bot en este canal.`)
                    .setFooter({ text: `${vClr.name} • Este aviso se borra en 4s` })
                    .setTimestamp();

                const doneMsg = await message.channel.send({ embeds: [clrEmbed] }).catch(() => null);
                if (doneMsg) setTimeout(() => doneMsg.delete().catch(() => { }), 4000);
                guildManager.logGuild(message.guild, '🧹', `!clear ejecutado en #${message.channel.name} (${deletedTotal} mensajes del bot borrados)`);
                return;
            } catch (err) {
                console.error('Error al ejecutar comando !clear:', err);
                return;
            }
        }

        // ----------------------------------------------------
        // COMANDO: !borrar (Elimina mensajes o el mensaje respondido)
        // ----------------------------------------------------
        if (['!borrar', '!delete', '!purge'].includes(command)) {
            try {
                // Caso 1: Si el usuario respondió a un mensaje específico con !borrar
                if (message.reference && message.reference.messageId) {
                    const repliedMsg = await message.channel.messages.fetch(message.reference.messageId).catch(() => null);
                    if (repliedMsg) {
                        await repliedMsg.delete().catch(() => { });
                    }
                    await message.delete().catch(() => { });
                    return;
                }

                // Caso 2: Si pasa un número como argumento, ej: !borrar 3
                const count = parseInt(args[1], 10);
                if (!isNaN(count) && count > 0) {
                    const deleteCount = Math.min(count + 1, 100);
                    await message.channel.bulkDelete(deleteCount, true).catch(async () => {
                        await message.delete().catch(() => { });
                    });
                    return;
                }

                // Caso 3: Solo escribió !borrar sin responder -> Busca y borra el último mensaje del bot en el canal
                const fetchedMessages = await message.channel.messages.fetch({ limit: 15 }).catch(() => null);
                if (fetchedMessages) {
                    const lastBotMsg = fetchedMessages.find(m => m.id !== message.id && m.author.id === client.user.id);
                    if (lastBotMsg) {
                        await lastBotMsg.delete().catch(() => { });
                    }
                }
                await message.delete().catch(() => { });
                return;
            } catch (err) {
                console.error('Error al ejecutar comando !borrar:', err);
                return;
            }
        }

        // ----------------------------------------------------
        // COMANDO: !estado / !status (Muestra el estado en tiempo real — aislado por servidor)
        // ----------------------------------------------------
        if (['!estado', '!status', '!servidor'].includes(command)) {
            try {
                const gId = message.guild?.id;
                const state = await fetchFiveMServerStatus();
                const embed = buildStatusEmbed(state, gId);
                const row = buildStatusActionRow(gId);
                const files = guildManager.resolveGuildVisuals(gId).files;

                return message.channel.send({ embeds: [embed], components: [row], files });
            } catch (err) {
                console.error('Error al enviar estado del servidor:', err);
                return;
            }
        }

        // ----------------------------------------------------
        // COMANDO: !fijar-estado / !panel-estado (Crea el panel auto-actualizable — aislado por servidor)
        // ----------------------------------------------------
        if (['!fijar-estado', '!panel-estado'].includes(command)) {
            await message.delete().catch(() => { });
            const hasStaff = isBotOwner(message.author.id) || await isStaffMember(message.member, message.guild, message.author.id);
            if (!hasStaff) {
                return sendDeniedAccessMessage(message);
            }
            try {
                const gId = message.guild?.id;
                const state = await fetchFiveMServerStatus();
                const embed = buildStatusEmbed(state, gId);
                const row = buildStatusActionRow(gId);
                const files = guildManager.resolveGuildVisuals(gId).files;

                const sentStatus = await message.channel.send({ embeds: [embed], components: [row], files });
                if (guildManager.isPrimaryGuild(gId)) {
                    liveStatusMessageRef = sentStatus;
                }
                await updateConfig('CHANNEL_STATUS_ID', message.channel.id, gId);
                guildManager.logGuild(message.guild, '📌', `Panel de estado fijado en #${message.channel.name}`);
                return;
            } catch (err) {
                console.error('Error al fijar panel de estado:', err);
                return;
            }
        }

        // ----------------------------------------------------
        // COMANDO: !stream / !directo (Publica anuncio de streamer — aislado por servidor)
        // ----------------------------------------------------
        if (['!stream', '!directo', '!streamer'].includes(command)) {
            try {
                const gId = message.guild?.id;
                const vStrCmd = guildManager.resolveGuildVisuals(gId);
                let targetUser = message.mentions.users.first();
                let filteredArgs = args.slice(1);

                if (targetUser) {
                    filteredArgs = filteredArgs.filter(arg => !arg.includes(targetUser.id));
                } else {
                    targetUser = message.author;
                }

                let urlArg = filteredArgs.find(arg => arg.startsWith('http') || arg.includes('twitch.tv') || arg.includes('kick.com') || arg.includes('youtube.com') || arg.includes('tiktok.com'));

                if (!urlArg) {
                    const slug = (vStrCmd.name || 'servidor').toLowerCase().replace(/[^a-z0-9]/g, '');
                    urlArg = `https://twitch.tv/${slug}`;
                }

                const titleArgs = filteredArgs.filter(arg => arg !== urlArg);
                let streamTitle = titleArgs.length > 0 ? titleArgs.join(' ') : null;

                if (!streamTitle) {
                    const targetMember = message.guild?.members.cache.get(targetUser.id) || null;
                    streamTitle = await fetchLiveStreamTitle(urlArg, targetMember, `🔥 Patrullaje y Rol en Directo | ${vStrCmd.name} 🇪🇸`, gId);
                }

                let platform = 'Twitch';
                if (urlArg.includes('kick.com')) platform = 'Kick';
                else if (urlArg.includes('youtube.com') || urlArg.includes('youtu.be')) platform = 'YouTube';
                else if (urlArg.includes('tiktok.com')) platform = 'TikTok';

                const res = await sendStreamerNotification({
                    userMention: `<@${targetUser.id}>`,
                    streamUrl: urlArg,
                    streamTitle,
                    platform,
                    avatarUrl: targetUser.displayAvatarURL({ dynamic: true }),
                    guildId: gId
                });

                if (res && res.success) {
                    await message.delete().catch(() => { });
                }
                return;
            } catch (err) {
                console.error('Error al ejecutar comando !stream:', err);
                return;
            }
        }

        // ----------------------------------------------------
        // COMANDO: !panel-stream / !notificarstream (Publica el botón interactivo de streamer — 100% aislado por servidor)
        // ----------------------------------------------------
        if (['!panel-stream', '!notificarstream', '!panel-directos', '!fijar-stream'].includes(command)) {
            await message.delete().catch(() => { });
            const hasStaff = isBotOwner(message.author.id) || await isStaffMember(message.member, message.guild, message.author.id);
            if (!hasStaff) {
                return sendDeniedAccessMessage(message);
            }
            try {
                const gId = message.guild?.id;
                const targetChannel = message.channel;
                await ensureStreamPanel(targetChannel.id, gId).catch(() => { });
                await updateConfig('CHANNEL_STREAM_PANEL_ID', targetChannel.id, gId);
                guildManager.logGuild(message.guild, '🟣', `Panel de stream publicado en #${targetChannel.name}`);
                return;
            } catch (err) {
                console.error('Error al publicar panel de stream:', err);
                return;
            }
        }

        // ----------------------------------------------------
        // COMANDO: !addstreamer / !setstreamer (Registra un streamer)
        // ----------------------------------------------------
        if (['!addstreamer', '!setstreamer', '!agregarstreamer', '!nuevostreamer'].includes(command)) {
            if (!isBotOwner(message.author.id)) {
                return sendDeniedAccessMessage(message);
            }

            const targetUser = message.mentions.users.first() || { id: args[1]?.replace(/[<@!>]/g, '') };
            const cleanArgs = args.slice(1).filter(arg => !arg.startsWith('<@') && arg !== targetUser.id);
            const link = cleanArgs.find(arg => arg.startsWith('http') || arg.includes('twitch.tv') || arg.includes('kick.com') || arg.includes('youtube.com') || arg.includes('tiktok.com')) || cleanArgs[0];

            if (!targetUser || !targetUser.id || !link) {
                const vAddH = guildManager.resolveGuildVisuals(message.guild?.id);
                return message.reply({
                    content: `❌ **Uso correcto:** \`!addstreamer @usuario <enlace_del_canal> [Título opcional]\`\n📌 *Ejemplos:* \n• **Kick:** \`!addstreamer @usuario https://kick.com/canal Rol en Kick ${vAddH.name}\`\n• **Twitch:** \`!addstreamer @usuario https://twitch.tv/canal Rol en ${vAddH.name}\`\n• **TikTok:** \`!addstreamer @usuario https://www.tiktok.com/@canal Directo en TikTok\``
                });
            }

            let fullUrl = link.startsWith('http') ? link : (link.includes('tiktok') ? `https://www.tiktok.com/@${link.replace(/^@/, '')}` : (link.includes('kick') ? `https://kick.com/${link.replace(/^@/, '')}` : `https://twitch.tv/${link.replace(/^@/, '')}`));
            let platform = 'Twitch';
            if (fullUrl.includes('kick.com')) platform = 'Kick';
            else if (fullUrl.includes('tiktok.com')) platform = 'TikTok';
            else if (fullUrl.includes('youtube.com') || fullUrl.includes('youtu.be')) platform = 'YouTube';

            const vStr = guildManager.resolveGuildVisuals(message.guild?.id);
            const titleParts = cleanArgs.filter(arg => arg !== link);
            const defaultTitle = titleParts.length > 0 ? titleParts.join(' ') : `🔥 Directo de ${platform} en ${vStr.name} 🇪🇸`;

            const streamerData = {
                url: fullUrl,
                platform,
                title: defaultTitle,
                name: targetUser.username || targetUser.id
            };

            if (platform === 'Twitch') { streamerData.twitchUrl = fullUrl; streamerData.twitchTitle = defaultTitle; }
            if (platform === 'Kick') { streamerData.kickUrl = fullUrl; streamerData.kickTitle = defaultTitle; }
            if (platform === 'TikTok') { streamerData.tiktokUrl = fullUrl; streamerData.tiktokTitle = defaultTitle; }

            saveStreamer(targetUser.id, streamerData, message.guild?.id);

            let platEmoji = '🟣';
            let platColor = 0x9146FF;
            if (platform === 'Kick') { platEmoji = '🟢'; platColor = 0x53FC18; }
            else if (platform === 'TikTok') { platEmoji = '🌸'; platColor = 0xFE2C55; }
            else if (platform === 'YouTube') { platEmoji = '🔴'; platColor = 0xFF0000; }

            const streamSuccessEmbed = new EmbedBuilder()
                .setColor(platColor)
                .setAuthor({ name: `SISTEMA DE STREAMERS | ${platform.toUpperCase()} • ${vStr.name} 🇪🇸`, iconURL: vStr.logoUrl || client.user.displayAvatarURL() })
                .setTitle(`${platEmoji} ¡Canal de ${platform} Registrado con Éxito!`)
                .setDescription(
                    `✨ El streamer ha sido dado de alta en la base de datos oficial.\n\n` +
                    `👤 **Streamer:** <@${targetUser.id}>\n` +
                    `📺 **Plataforma:** \`${platform}\`\n` +
                    `🔗 **Canal:** [${fullUrl}](${fullUrl})\n` +
                    `🏷️ **Título por defecto:** *"${defaultTitle}"*\n\n` +
                    `> 💡 *Al usar el panel de directos o iniciar stream se notificará automáticamente a la comunidad.*`
                )
                .setFooter({ text: `${vStr.name} • Creadores de Contenido` })
                .setTimestamp();

            return message.reply({ embeds: [streamSuccessEmbed], files: vStr.files });
        }

        // ----------------------------------------------------
        // SISTEMA INDEPENDIENTE: PANEL DE VALORACIÓN DE STAFF (!panel-valoracion)
        // ----------------------------------------------------
        if (['!panel-valoracion', '!panel-valoraciones', '!fijar-valoraciones'].includes(command)) {
            await message.delete().catch(() => { });
            if (!isBotOwner(message.author.id)) {
                return sendDeniedAccessMessage(message);
            }
            try {
                const gId = message.guild?.id;
                const targetChannel = message.channel;

                const embed = buildStaffRatingPanelEmbed(gId);
                const row = buildStaffRatingPanelRow();
                const files = guildManager.resolveGuildVisuals(gId, 'valoraciones').files;

                await targetChannel.send({
                    embeds: [embed],
                    components: [row],
                    files
                });

                // Guardar automáticamente el canal donde se envió como canal del panel de valoraciones SOLO de este servidor
                await updateConfig('CHANNEL_VALORACION_PANEL_ID', targetChannel.id, gId);
                console.log(`⭐ [PANEL VALORACIÓN] Panel de valoraciones publicado en #${targetChannel.name} (${targetChannel.id})`);
                return;
            } catch (err) {
                console.error('Error al publicar panel de valoraciones:', err);
                return;
            }
        }

        // ----------------------------------------------------
        // SISTEMA DE PLANTILLAS DE POSTULACIONES (!panel-plantillas / !verplantillas / !addplantilla / !delplantilla / !enviar)
        // ----------------------------------------------------
        if (['!panel-plantillas', '!panel-plantilla', '!panelplantillas', '!plantillas-panel', '!fijar-plantillas'].includes(command)) {
            await message.delete().catch(() => { });
            const hasStaff = isBotOwner(message.author.id) || await isStaffMember(message.member, message.guild, message.author.id);
            if (!hasStaff) {
                return sendDeniedAccessMessage(message);
            }

            try {
                const gId = message.guild?.id;
                if (gId && !guildManager.isPrimaryGuild(gId)) {
                    await syncGuildPlantillasFromMongo(gId).catch(() => {});
                }
                const targetChannel = message.channel;
                const embed = buildPlantillasPanelEmbed(gId);
                const row = buildPlantillasPanelRow();
                const files = guildManager.resolveGuildVisuals(gId, 'postulaciones').files;

                await targetChannel.send({
                    embeds: [embed],
                    components: [row],
                    files
                });

                guildManager.logGuild(message.guild, '📋', `Panel de plantillas publicado en #${targetChannel.name}`);
                return;
            } catch (err) {
                console.error('Error al publicar panel de plantillas:', err);
                return;
            }
        }

        // COMANDO DIRECTO EN TICKETS: !plantillas / !plantilla
        // El Staff lo escribe dentro del ticket -> borra su comando -> elige la plantilla -> borra el selector y la envía mencionando al usuario
        if (['!plantillas', '!plantilla'].includes(command)) {
            await message.delete().catch(() => {});
            const hasStaff = isBotOwner(message.author.id) || await isStaffMember(message.member, message.guild, message.author.id);
            if (!hasStaff) return;

            const gId = message.guild?.id;
            if (gId && !guildManager.isPrimaryGuild(gId)) {
                await syncGuildPlantillasFromMongo(gId).catch(() => {});
            }

            const data = getPlantillasData(gId);
            const entries = Object.entries(data.plantillas || {});
            if (entries.length === 0) {
                const emptyMsg = await message.channel.send('⚠️ No hay plantillas configuradas todavía en este servidor (`!addplantilla`).').catch(() => null);
                if (emptyMsg) setTimeout(() => emptyMsg.delete().catch(() => {}), 6000);
                return;
            }

            const v = guildManager.resolveGuildVisuals(gId);
            const options = entries.slice(0, 25).map(([key, p]) => ({
                label: (p.nombre || key).slice(0, 100),
                description: (p.descripcion || `Plantilla oficial de ${p.nombre || key}`).slice(0, 100),
                value: key,
                emoji: p.emoji || '📋'
            }));

            const selectRow = new ActionRowBuilder().addComponents(
                new StringSelectMenuBuilder()
                    .setCustomId(`select_send_plantilla_ticket_${message.author.id}`)
                    .setPlaceholder('📂 Elige la plantilla para enviar a este ticket...')
                    .addOptions(options)
            );

            const cancelRow = new ActionRowBuilder().addComponents(
                new ButtonBuilder()
                    .setCustomId(`btn_cancel_plantilla_ticket_${message.author.id}`)
                    .setLabel('Cancelar')
                    .setStyle(ButtonStyle.Secondary)
                    .setEmoji('✖️')
            );

            const pickerIcon = (v.config?.LOGO_URL && /^https?:\/\//i.test(v.config.LOGO_URL))
                ? v.config.LOGO_URL.trim()
                : (message.guild?.iconURL?.({ size: 256, extension: 'png' }) || undefined);
            const pickerEmbed = new EmbedBuilder()
                .setColor(v.color)
                .setAuthor({ name: `SELECTOR DE PLANTILLAS | ${v.name}`, iconURL: pickerIcon })
                .setDescription(
                    `🛡️ <@${message.author.id}>, selecciona abajo la **plantilla oficial** que quieres enviar a este ticket.\n` +
                    `> *Al seleccionarla, este menú se eliminará automáticamente y se enviará la plantilla mencionando al usuario.*`
                )
                .setFooter({ text: `${v.name} • Este selector se auto-elimina en 45s` });

            const pickerMsg = await message.channel.send({
                embeds: [pickerEmbed],
                components: [selectRow, cancelRow]
            }).catch(() => null);

            if (pickerMsg) {
                setTimeout(() => pickerMsg.delete().catch(() => {}), 45000);
            }
            return;
        }

        // VER PLANTILLAS CONFIGURADAS EN ESTE SERVIDOR: !verplantillas
        if (['!verplantillas', '!plantillas-lista', '!listaplantillas'].includes(command)) {
            const hasStaff = isBotOwner(message.author.id) || await isStaffMember(message.member, message.guild, message.author.id);
            if (!hasStaff) return;
            await message.delete().catch(() => {});

            const gId = message.guild?.id;
            if (gId && !guildManager.isPrimaryGuild(gId)) {
                await syncGuildPlantillasFromMongo(gId).catch(() => {});
            }
            const data = getPlantillasData(gId);
            const v = guildManager.resolveGuildVisuals(gId);
            const entries = Object.entries(data.plantillas || {});
            const lines = entries.length > 0
                ? entries.map(([k, p]) => `> ${p.emoji || '📋'} **${p.nombre}** (\`${k}\`)${p.descripcion ? ` — *${p.descripcion}*` : ''}`).join('\n')
                : '> *Sin plantillas configuradas todavía.*';

            const emb = new EmbedBuilder()
                .setColor(v.color)
                .setAuthor({ name: `PLANTILLAS CONFIGURADAS | ${v.name}`, iconURL: v.logoUrl })
                .setTitle(`📋 Plantillas de ${v.name} (${entries.length})`)
                .setDescription(
                    `${lines}\n\n` +
                    `⚙️ **Gestión rápida (solo este servidor):**\n` +
                    `> \`!addplantilla clave | emoji | Nombre | Descripción\` *(con el texto debajo o archivo .txt)*\n` +
                    `> \`!delplantilla clave\`\n` +
                    `> \`!panel-plantillas\` *(publicar panel actualizado)*`
                )
                .setTimestamp();
            const m = await message.channel.send({ embeds: [emb], files: v.files }).catch(() => null);
            if (m) setTimeout(() => m.delete().catch(() => {}), 20000);
            return;
        }

        // AÑADIR / EDITAR PLANTILLA EN LA DB DEDICADA DE ESTE SERVIDOR: !addplantilla clave | emoji | Nombre | Descripción
        if (['!addplantilla', '!setplantilla', '!crearplantilla'].includes(command)) {
            const hasStaff = isBotOwner(message.author.id) || await isStaffMember(message.member, message.guild, message.author.id);
            if (!hasStaff) return;
            const gId = message.guild?.id;
            if (!gId || guildManager.isPrimaryGuild(gId)) {
                return message.reply('ℹ️ En el servidor principal las plantillas se gestionan desde `plantillas.json`.');
            }

            const rawBody = message.content.slice(command.length).trim();
            const firstNewline = rawBody.indexOf('\n');
            const headerLine = (firstNewline === -1 ? rawBody : rawBody.slice(0, firstNewline)).trim();
            let contenido = firstNewline === -1 ? '' : rawBody.slice(firstNewline + 1).trim();

            const att = message.attachments.first();
            if (!contenido && att && att.url) {
                try {
                    const res = await fetch(att.url);
                    if (res.ok) contenido = (await res.text()).trim();
                } catch (_) {}
            }

            const parts = headerLine.split('|').map(s => s.trim());
            const rawKey = (parts[0] || '').toLowerCase().replace(/[^a-z0-9_-]/g, '_');
            const emoji = parts[1] || '📋';
            const nombre = parts[2] || rawKey;
            const descripcion = parts[3] || `Plantilla oficial de ${nombre}`;

            if (!rawKey || !contenido || contenido.length < 10) {
                return message.reply(
                    '⚠️ **Uso:**\n```text\n!addplantilla negocio | 💼 | Postulación Negocio | Apertura de negocios\nAquí debajo pega el texto completo de la plantilla...\n```\n*(También puedes adjuntar un archivo `.txt` con el texto de la plantilla)*'
                );
            }

            const Model = guildManager.getGuildModel(gId, 'GuildPlantilla', guildPlantillaSchema);
            const curCount = await Model.countDocuments({}).catch(() => 0);
            await Model.findOneAndUpdate(
                { key: rawKey },
                { key: rawKey, nombre, emoji, descripcion, contenido, order: curCount },
                { upsert: true }
            );
            await syncGuildPlantillasFromMongo(gId);
            await message.delete().catch(() => {});
            const ok = await message.channel.send(`✅ Plantilla **${emoji} ${nombre}** (\`${rawKey}\`) guardada en la base de datos de **${message.guild.name}**.`).catch(() => null);
            if (ok) setTimeout(() => ok.delete().catch(() => {}), 8000);
            return;
        }

        // ELIMINAR PLANTILLA DE ESTE SERVIDOR: !delplantilla <clave>
        if (['!delplantilla', '!borrarplantilla', '!eliminarplantilla'].includes(command)) {
            const hasStaff = isBotOwner(message.author.id) || await isStaffMember(message.member, message.guild, message.author.id);
            if (!hasStaff) return;
            const gId = message.guild?.id;
            if (!gId || guildManager.isPrimaryGuild(gId)) return;

            const rawKey = (args[1] || '').toLowerCase().trim();
            if (!rawKey) return message.reply('⚠️ **Uso:** `!delplantilla <clave>` *(usa `!verplantillas` para ver las claves)*.');

            const Model = guildManager.getGuildModel(gId, 'GuildPlantilla', guildPlantillaSchema);
            await Model.deleteOne({ key: rawKey }).catch(() => {});
            guildPlantillasCache.delete(String(gId));
            await syncGuildPlantillasFromMongo(gId);
            await message.delete().catch(() => {});
            const ok = await message.channel.send(`🗑️ Plantilla \`${rawKey}\` eliminada de **${message.guild.name}**.`).catch(() => null);
            if (ok) setTimeout(() => ok.delete().catch(() => {}), 7000);
            return;
        }

        // COMANDO REENVIAR PLANTILLA A UN TICKET O CANAL ESPECÍFICO: !enviar <ID_CANAL_O_TICKET>
        if (['!enviar', '!enviar-plantilla', '!send-plantilla', '!sendplantilla'].includes(command)) {
            await message.delete().catch(() => { });
            const hasStaff = await isStaffMember(message.member, message.guild, message.author.id);
            if (!hasStaff) return;

            const targetArg = args[1];
            if (!targetArg) {
                const helpMsg = await message.channel.send({
                    content: `⚠️ **Uso incorrecto:** Debes indicar la ID del ticket o canal al que deseas enviar la plantilla.\n📌 *Ejemplo:* \`!enviar 1517530849334136844\` o \`!enviar #ticket-1234\``
                }).catch(() => null);
                if (helpMsg) setTimeout(() => helpMsg.delete().catch(() => { }), 6000);
                return;
            }

            const cleanChannelId = targetArg.replace(/[<#>]/g, '').trim();
            const targetChannel = await client.channels.fetch(cleanChannelId).catch(() => null);

            if (!targetChannel) {
                const errChanMsg = await message.channel.send({
                    content: `❌ **Error:** No se pudo encontrar ningún canal o ticket con la ID: \`${cleanChannelId}\`. Asegúrate de que el bot tiene permisos para verlo.`
                }).catch(() => null);
                if (errChanMsg) setTimeout(() => errChanMsg.delete().catch(() => { }), 6000);
                return;
            }

            const staffSessionKey = `${message.guild?.id || 'global'}:${message.author.id}`;
            const lastPlantilla = lastGeneratedPlantillaByStaff.get(staffSessionKey) || lastGeneratedPlantillaByStaff.get(message.author.id);
            if (!lastPlantilla || !lastPlantilla.contenido) {
                const noPlanMsg = await message.channel.send({
                    content: `❌ **No tienes ninguna plantilla seleccionada recientemente.**\n💡 Haz clic en **"📋 Seleccionar Plantilla"** en el panel de plantillas para generar una primero.`
                }).catch(() => null);
                if (noPlanMsg) setTimeout(() => noPlanMsg.delete().catch(() => { }), 6000);
                return;
            }

            try {
                const { embed: sendEmbed, files, row } = buildPlantillaCardEmbed({
                    plantillaKey: lastPlantilla.key,
                    staffId: message.author.id,
                    staffMention: `<@${message.author.id}>`,
                    isTicket: true,
                    guildId: message.guild?.id
                });

                await targetChannel.send({
                    embeds: [sendEmbed],
                    components: [row],
                    files: files
                });

                // 🗑️ ELIMINAR EL MENSAJE DE VISTA PREVIA DEL CANAL ORIGINAL PARA DEJAR EL PANEL 100% LIMPIO
                try {
                    if (lastPlantilla.messageId) {
                        const originChan = await client.channels.fetch(lastPlantilla.channelId || message.channel.id).catch(() => null);
                        if (originChan) {
                            const msgToDelete = await originChan.messages.fetch(lastPlantilla.messageId).catch(() => null);
                            if (msgToDelete) {
                                await msgToDelete.delete().catch(() => { });
                            }
                        }
                    } else {
                        const recentMsgs = await message.channel.messages.fetch({ limit: 8 }).catch(() => null);
                        if (recentMsgs) {
                            for (const [, rMsg] of recentMsgs) {
                                if (rMsg.author.id === client.user.id && rMsg.embeds.length > 0) {
                                    const authorName = rMsg.embeds[0].author?.name || '';
                                    if (authorName.includes('PLANTILLA OFICIAL') && !rMsg.components?.[0]?.components?.[0]?.customId?.includes('btn_abrir_selector_plantillas')) {
                                        await rMsg.delete().catch(() => { });
                                        break;
                                    }
                                }
                            }
                        }
                    }
                } catch (cleanErr) { }

                // Limpiar referencia de memoria
                lastGeneratedPlantillaByStaff.delete(staffSessionKey);
                lastGeneratedPlantillaByStaff.delete(message.author.id);

                const confirmMsg = await message.channel.send({
                    content: `✅ **¡Plantilla (${lastPlantilla.emoji} ${lastPlantilla.nombre}) enviada con éxito al ticket <#${targetChannel.id}>!**`
                }).catch(() => null);
                if (confirmMsg) setTimeout(() => confirmMsg.delete().catch(() => { }), 3500);
                return;
            } catch (errSend) {
                console.error('Error al reenviar plantilla al ticket:', errSend);
                const failMsg = await message.channel.send({
                    content: `❌ Hubo un fallo al enviar el mensaje al canal <#${targetChannel.id}>. Revisa los permisos del bot en ese ticket.`
                }).catch(() => null);
                if (failMsg) setTimeout(() => failMsg.delete().catch(() => { }), 6000);
                return;
            }
        }

        // ----------------------------------------------------
        // SISTEMA DE SANCIONES STAFF (!panel-sanciones / !sancionar / !sanciones)
        // ----------------------------------------------------
        // COMANDO: !panel-sanciones / !fijar-sanciones (Publica el panel con el botón de registrar sanción)
        if (['!panel-sanciones', '!panel-sancion', '!panelsanciones', '!fijar-sanciones', '!fijar-panel-sanciones'].includes(command)) {
            await message.delete().catch(() => { });
            if (!isBotOwner(message.author.id)) {
                return sendDeniedAccessMessage(message);
            }
            try {
                const gId = message.guild?.id;
                const targetChannel = message.channel;
                const embed = buildSancionesPanelEmbed(gId);
                const row = buildSancionesPanelRow();
                const files = guildManager.resolveGuildVisuals(gId, 'sanciones').files;

                await targetChannel.send({
                    embeds: [embed],
                    components: [row],
                    files
                });

                await updateConfig('CHANNEL_SANCIONES_PANEL_ID', targetChannel.id, gId);
                console.log(`⚖️ [PANEL SANCIONES] Panel de sanciones publicado en #${targetChannel.name} (${targetChannel.id})`);
                return;
            } catch (err) {
                console.error('Error al publicar panel de sanciones:', err);
                return;
            }
        }

        // COMANDO MANUAL: !sancionar @usuario <Sanción> <Motivo...> (con foto adjunta opcional)
        if (['!sancionar', '!sancion', '!warn', '!ban', '!permaban'].includes(command)) {
            await message.delete().catch(() => { });
            const hasStaff = await isStaffMember(message.member, message.guild, message.author.id);
            if (!hasStaff) return;

            const targetUser = message.mentions.users.first();
            const cleanArgs = args.slice(1).filter(a => !a.startsWith('<@'));

            if (!targetUser || cleanArgs.length < 2) {
                const helpMsg = await message.channel.send({
                    content: '⚠️ **Uso:** `!sancionar @usuario <Sanción/Escenario> <Breve explicación>` *(Puedes adjuntar la captura al enviar el mensaje)*\n📌 *Ejemplo:* `!sancionar @pepe Permaban Portaba un RPG en su inventario`'
                }).catch(() => null);
                if (helpMsg) setTimeout(() => helpMsg.delete().catch(() => { }), 6000);
                return;
            }

            const punishment = cleanArgs[0];
            const reason = cleanArgs.slice(1).join(' ');
            const attachment = message.attachments.first();
            const imageUrl = attachment ? attachment.url : null;
            const sancionId = Date.now().toString().slice(-4);

            const gIdSan = message.guild?.id;
            const gCfgSan = guildManager.getGuildConfig(gIdSan);
            const sancionObj = {
                id: sancionId,
                reporterId: message.author.id,
                reporterTag: message.author.tag || message.author.username,
                targetId: targetUser.id,
                targetTag: targetUser.tag || targetUser.username,
                reason,
                punishment,
                involvedStaff: `<@${message.author.id}>`,
                imageUrl,
                channelId: message.channel.id,
                guildId: gIdSan
            };

            await saveSancionRecord(sancionObj, gIdSan);

            const { embed, files } = buildSancionCardEmbed(sancionObj);
            const targetChannelId = gCfgSan.CHANNEL_SANCIONES_ID || message.channel.id;
            const targetChannel = await client.channels.fetch(targetChannelId).catch(() => message.channel);

            await targetChannel.send({ embeds: [embed], files }).catch(e => console.error('Error al enviar sancion:', e));
            return;
        }

        // COMANDO: !sanciones @usuario / !historial @usuario
        if (['!sanciones', '!historial-sanciones', '!historial'].includes(command)) {
            await message.delete().catch(() => { });
            const hasStaff = await isStaffMember(message.member, message.guild, message.author.id);
            if (!hasStaff) return;

            const targetUser = message.mentions.users.first() || { id: args[1]?.replace(/[<@!>]/g, '') };
            if (!targetUser || !targetUser.id) {
                const helpMsg = await message.channel.send('⚠️ **Uso:** `!sanciones @usuario` o `!sanciones <ID>`').catch(() => null);
                if (helpMsg) setTimeout(() => helpMsg.delete().catch(() => { }), 5000);
                return;
            }

            const allSanciones = getSancionesData(message.guild?.id);
            const userSanciones = allSanciones.filter(s => s.targetId === targetUser.id);

            let desc = '';
            if (userSanciones.length === 0) {
                desc = `🟢 El usuario <@${targetUser.id}> (\`${targetUser.id}\`) **no tiene sanciones registradas** en el historial.`;
            } else {
                desc = `📋 **Total de sanciones acumuladas:** \`${userSanciones.length}\`\n\n`;
                userSanciones.slice(-5).reverse().forEach((s, idx) => {
                    desc += `**#${s.id || idx + 1} | ${s.punishment || 'Sanción'}**\n` +
                        `> 👮 **Staff:** <@${s.reporterId}>\n` +
                        `> 📝 **Motivo:** *"${s.reason || 'Sin motivo'}"*\n` +
                        (s.imageUrl ? `> 📸 [Ver Captura de Prueba](${s.imageUrl})\n` : '') +
                        `\n`;
                });
            }

            const vHist = guildManager.resolveGuildVisuals(message.guild?.id);
            const histEmbed = new EmbedBuilder()
                .setColor(userSanciones.length > 0 ? 0xE74C3C : 0x2ECC71)
                .setTitle(`🚨 Historial Disciplinario • <@${targetUser.id}>`)
                .setDescription(desc)
                .setFooter({ text: `${vHist.name} • Base de Datos de Moderación` })
                .setTimestamp();

            const histMsg = await message.channel.send({ embeds: [histEmbed] }).catch(() => null);
            if (histMsg) setTimeout(() => histMsg.delete().catch(() => { }), 20000);
            return;
        }

        // ==========================================
        // SISTEMA DE EVENTOS STAFF (!panel-eventos / !evento / !eventos)
        // ==========================================
        // COMANDO: !panel-eventos / !fijar-eventos (Publica el panel con el botón de crear evento)
        if (['!panel-eventos', '!panel-evento', '!eventos-panel', '!fijar-eventos', '!fijar-panel-eventos'].includes(command)) {
            await message.delete().catch(() => { });
            if (!isBotOwner(message.author.id)) {
                return sendDeniedAccessMessage(message);
            }
            try {
                const gId = message.guild?.id;
                const targetChannel = message.channel;
                const embed = buildEventosPanelEmbed(gId);
                const row = buildEventosPanelRow();
                const files = guildManager.resolveGuildVisuals(gId, 'eventos').files;

                await targetChannel.send({
                    embeds: [embed],
                    components: [row],
                    files
                });

                await updateConfig('CHANNEL_EVENTOS_PANEL_ID', targetChannel.id, gId);
                console.log(`🎉 [PANEL EVENTOS] Panel de eventos publicado en #${targetChannel.name} (${targetChannel.id})`);
                return;
            } catch (err) {
                console.error('Error al publicar panel de eventos:', err);
                return;
            }
        }

        // COMANDO MANUAL: !evento <Título | Hora | Lugar | Organiza | Descripción> (con flyer adjunto opcional)
        if (['!evento', '!eventos', '!crearevento', '!anunciarevinto', '!anunciarevents'].includes(command)) {
            await message.delete().catch(() => { });
            const hasStaff = await isStaffMember(message.member, message.guild, message.author.id);
            if (!hasStaff) return;

            const fullText = args.slice(1).join(' ').trim();
            if (!fullText) {
                const helpMsg = await message.channel.send({
                    content: '⚠️ **Uso:** `!evento <Título> | <Hora> | <Lugar> | <Organiza> | <Descripción>` *(Adjunta el cartel al enviar el mensaje)*\n📌 *Ejemplo:* `!evento Quedada JDM | 18:00 | Taller Pit Stop | Taller Pit Stop | Gran exhibición de coches retro y japoneses!`'
                }).catch(() => null);
                if (helpMsg) setTimeout(() => helpMsg.delete().catch(() => { }), 8000);
                return;
            }

            const gIdEv = message.guild?.id;
            const vEv = guildManager.resolveGuildVisuals(gIdEv);
            const gCfgEv = vEv.config;
            const parts = fullText.split('|').map(p => p.trim());
            const title = parts[0] || `Evento Oficial ${vEv.name}`;
            const hora = parts[1] || '';
            const lugar = parts[2] || '';
            const organiza = parts[3] || `Staff ${vEv.name}`;
            const description = parts.slice(4).join(' | ') || (parts.length === 1 ? parts[0] : '');

            const attachment = message.attachments.first();
            const imageUrl = attachment ? attachment.url : null;
            const eventoId = Date.now().toString().slice(-4);

            const eventoObj = {
                id: eventoId,
                reporterId: message.author.id,
                reporterTag: message.author.tag || message.author.username,
                title,
                description,
                hora,
                lugar,
                organiza,
                ping: '@everyone',
                imageUrl,
                channelId: message.channel.id,
                guildId: gIdEv
            };

            await saveEventoRecord(eventoObj, gIdEv);

            const { embeds, embed, files, pingText } = buildEventoCardEmbed(eventoObj);
            const targetChannelId = (gCfgEv.CHANNEL_EVENTOS_ID && gCfgEv.CHANNEL_EVENTOS_ID.trim()) ? gCfgEv.CHANNEL_EVENTOS_ID.trim() : message.channel.id;
            const targetChannel = await client.channels.fetch(targetChannelId).catch(() => message.channel);

            await targetChannel.send({ content: pingText || '@everyone', embeds: embeds || [embed], files }).catch(e => console.error('Error al enviar evento:', e));
            return;
        }

        // COMANDO: !tops / !top-staff / !ranking-staff / !panel-tops (Envía el Ranking de Valoraciones de forma instantánea)
        if (['!tops', '!top-staff', '!ranking-staff', '!stats-staff', '!valoraciones', '!topstaff', '!panel-tops', '!fijar-tops', '!ranking'].includes(command)) {
            await message.delete().catch(() => { });
            if (!isBotOwner(message.author.id)) {
                return sendDeniedAccessMessage(message);
            }
            try {
                const gId = message.guild?.id;
                const targetChannel = message.channel;
                const { topEmbed, files } = buildStaffTopRankingEmbed(gId);

                const sentMsg = await targetChannel.send({ embeds: [topEmbed], files }).catch(async (sendErr) => {
                    console.error('❌ [ERROR ENVIAR TOPS CON ASSETS]:', sendErr);
                    const safeEmbed = EmbedBuilder.from(topEmbed).setImage(null).setThumbnail(client.user.displayAvatarURL());
                    return await targetChannel.send({ embeds: [safeEmbed] }).catch(err2 => {
                        console.error('❌ [ERROR CRÍTICO ENVIAR TOPS]:', err2);
                        return null;
                    });
                });

                if (sentMsg) {
                    await updateConfig('CHANNEL_VALORACION_PANEL_ID', targetChannel.id, gId);
                    await updateConfig('MESSAGE_TOP_STAFF_ID', sentMsg.id, gId);
                    console.log(`🏆 [PANEL TOP STAFF] Mensaje publicado al instante en #${targetChannel.name} (Msg ID: ${sentMsg.id})`);
                }
                return;
            } catch (err) {
                console.error('Error al enviar panel instantáneo de tops:', err);
                return;
            }
        }

        // COMANDO: !sync-valoraciones / !recuperar-valoraciones (Escanea todo el canal y sincroniza a fondo)
        if (['!sync-valoraciones', '!syncvaloraciones', '!escanear-valoraciones', '!recuperar-valoraciones'].includes(command)) {
            await message.delete().catch(() => { });
            if (!isBotOwner(message.author.id)) {
                return sendDeniedAccessMessage(message);
            }
            try {
                const statusMsg = await message.channel.send('⏳ **Escaneando el canal de valoraciones para sincronizar el Top...**').catch(() => null);
                const syncRes = await syncStaffRatingsFromChannel();
                
                if (syncRes.success) {
                    await updateStaffTopRankingPanel().catch(() => { });
                    if (statusMsg) {
                        await statusMsg.edit(`✅ **Sincronización completada:**\n> 📥 Nuevas valoraciones importadas: \`${syncRes.importedCount}\`\n> 📊 Total de valoraciones registradas: \`${syncRes.totalRatings}\`\n> 🏆 El panel de Tops ha sido actualizado.`);
                        setTimeout(() => statusMsg.delete().catch(() => { }), 8000);
                    }
                } else {
                    if (statusMsg) {
                        await statusMsg.edit(`❌ **Error al sincronizar:** ${syncRes.error}`);
                        setTimeout(() => statusMsg.delete().catch(() => { }), 8000);
                    }
                }
                return;
            } catch (err) {
                console.error('Error en comando !sync-valoraciones:', err);
                return;
            }
        }

        // COMANDO: !addstaff @usuario/@rol/<ID> / !delstaff @usuario / !staffs
        // - Si recibe un ID o mención de ROL -> configura ese rol como ROLE_STAFF_ID del servidor (permisos Staff del bot)
        // - Si recibe un usuario -> lo añade a la lista de Staffs valorables del servidor
        if (['!addstaff', '!agregarstaff', '!nuevostaff'].includes(command)) {
            await message.delete().catch(() => { });
            if (!isBotOwner(message.author.id)) {
                return sendDeniedAccessMessage(message);
            }

            const rawTarget = args[1]?.replace(/[<@!&>]/g, '').trim();
            if (!rawTarget) {
                const helpEmbed = buildBrandedNoticeEmbed(message.guild, {
                    category: 'GESTIÓN DE STAFF',
                    title: '⚠️┃Uso Correcto de !addstaff',
                    description:
                        `> 🛡️ \`!addstaff <ID_Rol_Staff>\` ➔ Configura y sincroniza el rol principal de Staff.\n` +
                        `> 👤 \`!addstaff @usuario\` ➔ Añade manualmente un miembro al menú de valoraciones.`,
                    color: 0xF1C40F
                });
                const helpMsg = await message.channel.send({ embeds: [helpEmbed] }).catch(() => null);
                if (helpMsg) setTimeout(() => helpMsg.delete().catch(() => { }), 6000);
                return;
            }

            // 1. Comprobar si el argumento es un ROL del servidor
            const mentionedRole = message.mentions.roles.first();
            const targetRole = mentionedRole
                || (message.guild ? (message.guild.roles.cache.get(rawTarget) || await message.guild.roles.fetch(rawTarget).catch(() => null)) : null);

            if (targetRole) {
                await updateConfig('ROLE_STAFF_ID', targetRole.id, message.guild?.id);
                await updateConfig('AUTO_SYNC_STAFF_ROLE', true, message.guild?.id);
                const syncRes = await syncStaffListFromRole(message.guild, true);
                const vSt = guildManager.resolveGuildVisuals(message.guild?.id);
                const roleEmbed = buildBrandedNoticeEmbed(message.guild, {
                    category: 'SISTEMA DE VALORACIONES',
                    title: '🛡️┃Rol de Staff Configurado y Sincronizado',
                    description:
                        `✅ El rol <@&${targetRole.id}> (\`${targetRole.id}\`) ha sido configurado como **Rol Oficial de Staff** en **${vSt.name}**.\n\n` +
                        `👥 **Staffs sincronizados automáticamente:** \`${syncRes.total}\` activos *(+${syncRes.added} añadidos, -${syncRes.removed} retirados)*\n\n` +
                        `> 🔑 *Todos los miembros con este rol tienen acceso a las funciones de Staff del bot.*\n` +
                        `> 🔄 *Auto-actualización activa: si entra un nuevo Staff, pierde el rol o sale del servidor, se actualizará solo en el menú de valoraciones y en el panel de Tops.*`,
                    footerText: `${vSt.name} • Permisos y Sincronización Automática de Staff`
                });
                const okMsg = await message.channel.send({ embeds: [roleEmbed] }).catch(() => null);
                if (okMsg) setTimeout(() => okMsg.delete().catch(() => { }), 10000);
                return;
            }

            // 2. Si no es un rol, tratarlo como usuario para la lista de valoraciones
            const targetUser = message.mentions.users.first() || { id: rawTarget };
            const tag = targetUser.tag || targetUser.username || 'Staff';
            addStaffMemberToRating(targetUser.id, tag, message.guild?.id);
            const addedEmbed = buildBrandedNoticeEmbed(message.guild, {
                category: 'SISTEMA DE VALORACIONES',
                title: '✅┃Staff Añadido a Valoraciones',
                description: `👤 <@${targetUser.id}> (\`${targetUser.id}\`) ha sido añadido correctamente al menú de valoraciones de este servidor.`,
                color: 0x2ECC71
            });
            const successMsg = await message.channel.send({ embeds: [addedEmbed] }).catch(() => null);
            if (successMsg) setTimeout(() => successMsg.delete().catch(() => { }), 6000);
            return;
        }

        if (['!delstaff', '!eliminarstaff', '!quitarstaff'].includes(command)) {
            await message.delete().catch(() => { });
            if (!isBotOwner(message.author.id)) {
                return sendDeniedAccessMessage(message);
            }

            const rawTarget = args[1]?.replace(/[<@!>]/g, '').trim();
            const targetUser = message.mentions.users.first() || (rawTarget ? { id: rawTarget } : null);
            if (!targetUser || !targetUser.id) {
                const helpEmbed = buildBrandedNoticeEmbed(message.guild, {
                    category: 'GESTIÓN DE STAFF',
                    title: '⚠️┃Uso Correcto de !delstaff',
                    description: `> 🗑️ \`!delstaff @usuario\` o \`!delstaff <ID>\` para retirar un miembro del menú de valoraciones.`,
                    color: 0xF1C40F
                });
                const helpMsg = await message.channel.send({ embeds: [helpEmbed] }).catch(() => null);
                if (helpMsg) setTimeout(() => helpMsg.delete().catch(() => { }), 5000);
                return;
            }

            removeStaffMemberFromRating(targetUser.id, message.guild?.id);
            const delEmbed = buildBrandedNoticeEmbed(message.guild, {
                category: 'SISTEMA DE VALORACIONES',
                title: '🗑️┃Staff Retirado del Sistema',
                description:
                    `👤 <@${targetUser.id}> (\`${targetUser.id}\`) ha sido retirado del menú y **todas sus valoraciones han sido eliminadas por completo**.\n\n` +
                    `> 🏆 *El ranking de Tops se ha actualizado automáticamente.*`,
                color: 0xE74C3C
            });
            const successMsg = await message.channel.send({ embeds: [delEmbed] }).catch(() => null);
            if (successMsg) setTimeout(() => successMsg.delete().catch(() => { }), 7000);
            return;
        }

        // COMANDO: !delvaloracion @usuario o !delvaloracion <ID> (Elimina las valoraciones/reseñas de un Staff y auto-actualiza Tops)
        if (['!delvaloracion', '!delvaloraciones', '!borrarvaloracion', '!borrarvaloraciones', '!eliminarvaloracion', '!limpiarvaloracion'].includes(command)) {
            await message.delete().catch(() => { });
            if (!isBotOwner(message.author.id)) {
                return sendDeniedAccessMessage(message);
            }

            const rawIdArg = args.slice(1).find(a => !a.startsWith('!'));
            const targetUser = message.mentions.users.first();
            const targetId = targetUser ? targetUser.id : (rawIdArg ? rawIdArg.replace(/[<@!>]/g, '') : null);

            if (!targetId) {
                const helpEmbed = buildBrandedNoticeEmbed(message.guild, {
                    category: 'SISTEMA DE VALORACIONES',
                    title: '⚠️┃Uso Correcto de !delvaloracion',
                    description: `> 🗑️ \`!delvaloracion @usuario\` o \`!delvaloracion <ID_Staff>\` para purgar sus valoraciones.`,
                    color: 0xF1C40F
                });
                const helpMsg = await message.channel.send({ embeds: [helpEmbed] }).catch(() => null);
                if (helpMsg) setTimeout(() => helpMsg.delete().catch(() => { }), 5000);
                return;
            }

            const gId = message.guild?.id;
            const currentData = getStaffRatingsData(gId);
            const prevRatingsCount = (currentData.ratings || []).filter(r => r.staffId === targetId).length;

            currentData.ratings = (currentData.ratings || []).filter(r => r.staffId !== targetId);
            if (currentData.stats && currentData.stats[targetId]) {
                delete currentData.stats[targetId];
            }

            saveStaffRatingsData(currentData, gId);
            await updateStaffTopRankingPanel(gId).catch(() => { });

            const purgeEmbed = buildBrandedNoticeEmbed(message.guild, {
                category: 'SISTEMA DE VALORACIONES',
                title: '🗑️┃Valoraciones Eliminadas',
                description:
                    `Se han purgado **${prevRatingsCount}** reseña(s) de <@${targetId}> (\`${targetId}\`).\n\n` +
                    `> 🏆 *El ranking de Tops ha sido actualizado automáticamente.*`,
                color: 0xE74C3C
            });
            const successMsg = await message.channel.send({ embeds: [purgeEmbed] }).catch(() => null);
            if (successMsg) setTimeout(() => successMsg.delete().catch(() => { }), 7000);
            return;
        }

        if (['!staffs', '!listastaff', '!stafflist'].includes(command)) {
            await message.delete().catch(() => { });
            if (!isBotOwner(message.author.id)) {
                return sendDeniedAccessMessage(message);
            }
            const gId = message.guild?.id;
            const gVis = guildManager.resolveGuildVisuals(gId);
            const mainRoleId = resolveMainStaffRoleId(message.guild);
            if (message.guild) {
                await syncStaffListFromRole(message.guild, true).catch(() => {});
            }
            const data = getStaffRatingsData(gId);
            const staffList = data.staffList || [];

            let desc = mainRoleId
                ? `> 🪪 **Rol Staff sincronizado automáticamente:** <@&${mainRoleId}> (\`${mainRoleId}\`)\n> 👥 **Total Staffs activos:** \`${staffList.length}\`\n\n`
                : '';
            if (staffList.length === 0) {
                desc += 'ℹ️ No hay ningún miembro con el rol de Staff configurado en este servidor.';
            } else {
                for (let i = 0; i < staffList.length; i++) {
                    const sId = staffList[i];
                    let member = message.guild?.members?.cache?.get(sId);
                    if (!member && message.guild) {
                        member = await message.guild.members.fetch(sId).catch(() => null);
                    }
                    const mentionText = member ? `<@${sId}>` : `\`Staff (${sId})\``;
                    desc += `> \`#${i + 1}\` ${mentionText} (\`${sId}\`)\n`;
                }
            }

            const staffListEmbed = new EmbedBuilder()
                .setColor(gVis.color)
                .setTitle(`🛡️ Lista de Staffs Activos • ${gVis.name}`)
                .setDescription(desc.slice(0, 4000))
                .setFooter({ text: `${gVis.name} • Sincronización automática por rol Staff (sin comandos manuales)` });

            const listMsg = await message.channel.send({ embeds: [staffListEmbed] }).catch(() => null);
            if (listMsg) setTimeout(() => listMsg.delete().catch(() => { }), 15000);
            return;
        }

        // ====================================================
        // 👑 COMANDOS EXCLUSIVOS DEL CREADOR (OWNER_ID: 418558256840179722)
        // ====================================================

        // Función para manejar intentos no autorizados de comandos con prefijo !
        async function sendDeniedAccessMessage(msg) {
            try {
                // Borrar inmediatamente el comando del chat
                await msg.delete().catch(() => { });

                const logoPath = getLogoPath();
                const vDen = guildManager.resolveGuildVisuals(msg.guild?.id);
                const files = [...vDen.files];
                const iconURL = vDen.logoUrl || client.user.displayAvatarURL();

                const deniedEmbed = new EmbedBuilder()
                    .setColor(0xE74C3C)
                    .setAuthor({
                        name: `ACCESO DENEGADO • SEGURIDAD ${vDen.name}`,
                        iconURL: iconURL
                    })
                    .setDescription(
                        `⛔ <@${msg.author.id}>, este comando de administración y configuración es de uso **exclusivo para el Propietario / Owner** del bot.\n\n` +
                        `> 🔒 *Tu solicitud ha sido bloqueada y registrada por el sistema de seguridad.*`
                    )
                    .setFooter({ text: `${vDen.name} • Mensaje temporal (se auto-eliminará en 5s)` })
                    .setTimestamp();

                const sent = await msg.channel.send({ embeds: [deniedEmbed], files }).catch(() => null);
                if (sent) {
                    setTimeout(() => sent.delete().catch(() => { }), 5000);
                }
            } catch (err) { }
        }

        // Función para construir el Embed y Archivos del Panel de Control de Admin (100% aislado por servidor)
        function buildAdminEmbed(authorId, guildId = null) {
            const vAdm = guildManager.resolveGuildVisuals(guildId);
            const cfg = vAdm.config || botConfig;
            const files = [...vAdm.files];
            const iconUrl = vAdm.logoUrl || client.user.displayAvatarURL();

            const formatChannel = (id) => id ? `<#${id}> \`(${id})\`` : '`🔴 No configurado`';
            const formatRole = (id) => id ? `<@&${id}> \`(${id})\`` : '`🔴 No configurado`';

            const adminEmbed = new EmbedBuilder()
                .setColor(vAdm.color)
                .setAuthor({
                    name: `PANEL DE CONTROL DEL CREADOR | ${vAdm.name} 🇪🇸`,
                    iconURL: iconUrl
                })
                .setThumbnail(iconUrl)
                .setTitle(`👑 Panel de Configuración de Canales • ${vAdm.name}`)
                .setDescription(
                    `Hola <@${authorId}>, desde aquí puedes ver y gestionar cualquier canal, rol o IP de **${vAdm.name}**.\n\n` +
                    `📋 **CANALES DE WHITELIST & ENTREVISTAS:**\n` +
                    `> 📥 **Solicitudes:** ${formatChannel(cfg.CHANNEL_SOLICITUDES_ID)}\n` +
                    `> ✅ **Aprobados:** ${formatChannel(cfg.CHANNEL_APROBADOS_ID)}\n` +
                    `> ❌ **Denegados:** ${formatChannel(cfg.CHANNEL_DENEGADOS_ID)}\n` +
                    `> 🎙️ **Fichas Entrevistas:** ${formatChannel(cfg.CHANNEL_ENTREVISTAS_ID)}\n\n` +
                    `🟣 **CANALES DE STREAMERS:**\n` +
                    `> 🔘 **Panel Botón Directo:** ${formatChannel(cfg.CHANNEL_STREAM_PANEL_ID)}\n` +
                    `> 📢 **Canal de Avisos Stream:** ${formatChannel(cfg.CHANNEL_STREAMERS_ID)}\n\n` +
                    `🌐 **CANALES DEL SERVIDOR & ESTADO:**\n` +
                    `> 👋 **Bienvenidas:** ${formatChannel(cfg.CHANNEL_BIENVENIDAS_ID)}\n` +
                    `> 📊 **Panel Estado FiveM:** ${formatChannel(cfg.CHANNEL_STATUS_ID)}\n` +
                    `> 📜 **Normativas:** ${formatChannel(cfg.CHANNEL_NORMATIVAS_ID)}\n` +
                    `> 🎫 **Tickets / Soporte:** ${formatChannel(cfg.CHANNEL_TICKETS_ID)}\n` +
                    `> 💬 **General:** ${formatChannel(cfg.CHANNEL_GENERAL_ID)}\n\n` +
                    `🤖 **CANALES DE CONSULTAS IA:**\n` +
                    `> 🛡️ **Consultas Staff (Canal 1):** ${formatChannel(cfg.CHANNEL_CONSULTAS_STAFF_ID)}\n` +
                    `> 👥 **Consultas Usuarios (Canal 2):** ${formatChannel(cfg.CHANNEL_CONSULTAS_USERS_ID)}\n\n` +
                    `🚨 **CANALES DE MODERACIÓN & EVENTOS:**\n` +
                    `> ⚖️ **Sanciones:** ${formatChannel(cfg.CHANNEL_SANCIONES_ID)}\n` +
                    `> 📋 **Panel Sanciones:** ${formatChannel(cfg.CHANNEL_SANCIONES_PANEL_ID)}\n` +
                    `> 🎉 **Eventos Oficiales:** ${formatChannel(cfg.CHANNEL_EVENTOS_ID)}\n` +
                    `> 📢 **Panel Eventos:** ${formatChannel(cfg.CHANNEL_EVENTOS_PANEL_ID)}\n\n` +
                    `🛡️ **ROLES:**\n` +
                    `> 👑 **Staff:** ${formatRole(cfg.ROLE_STAFF_ID)}\n` +
                    `> 🟣 **Streamer:** ${formatRole(cfg.ROLE_STREAMER_ID)}\n\n` +
                    `🎮 **DATOS FIVEM:**\n` +
                    `> 📡 **IP/Puerto:** \`${cfg.FIVEM_SERVER_IP || 'No definida'}\`\n` +
                    `> 🔗 **CFX Code:** \`${cfg.FIVEM_CFX_CODE || 'No definido'}\`\n\n` +
                    `────────────────────────────\n` +
                    `⚙️ **¿CÓMO CAMBIAR LOS CANALES Y AJUSTES?**\n` +
                    `• \`!setcanal bienvenidas <#canal o ID>\` *(Avisos de bienvenida)*\n` +
                    `• \`!setcanal streampanel <#canal o ID>\` *(Donde va el botón)*\n` +
                    `• \`!setcanal streamaviso <#canal o ID>\` *(Donde se publica el directo)*\n` +
                    `• \`!setcanal eventos <#canal o ID>\` *(Donde se publican los eventos)*\n` +
                    `• \`!setcanal paneleventos <#canal o ID>\` *(Donde va el botón de eventos)*\n` +
                    `• \`!setcanal sanciones <#canal o ID>\`\n` +
                    `• \`!setcanal normativas <#canal o ID>\`\n` +
                    `• \`!setcanal tickets <#canal o ID>\`\n` +
                    `• \`!setcanal general <#canal o ID>\`\n` +
                    `• \`!setcanal consultas <#canal o ID>\` *(Consultas Staff)*\n` +
                    `• \`!setcanal consultas2 <#canal o ID>\` *(Consultas Usuarios)*\n` +
                    `• \`!setrol staff <@rol o ID>\`\n` +
                    `• \`!setrol streamer <@rol o ID>\`\n` +
                    `• \`!setip <ip:puerto>\` • \`!setcfx <codigo>\`\n` +
                    `• \`!reiniciar-paneles\` *(Actualiza los paneles de ${vAdm.name})*`
                )
                .setFooter({
                    text: `${vAdm.name} • Configuración del Servidor`,
                    iconURL: iconUrl
                })
                .setTimestamp();

            return { adminEmbed, files };
        }

        // 1. PANEL DE ADMINISTRACIÓN Y CONFIGURACIÓN (!admin, !config)
        if (['!admin', '!panel-admin', '!config', '!ajustes'].includes(command)) {
            if (!isBotOwner(message.author.id)) {
                return sendDeniedAccessMessage(message);
            }

            try {
                const { adminEmbed, files } = buildAdminEmbed(message.author.id, message.guild?.id);
                return message.reply({ embeds: [adminEmbed], files });
            } catch (err) {
                console.error('Error al mostrar panel admin:', err);
                return message.reply({ content: `❌ Error al abrir el panel admin: ${err.message}` });
            }
        }

        // 2. COMANDO PARA CAMBIAR CANALES (!setcanal <tipo> <#canal o ID>)
        if (command === '!setcanal') {
            if (!isBotOwner(message.author.id)) {
                return sendDeniedAccessMessage(message);
            }

            const tipo = (args[1] || '').toLowerCase();
            const rawTarget = args[2];

            if (!tipo || !rawTarget) {
                return message.reply({
                    content: `❌ **Uso:** \`!setcanal <tipo> <#canal o ID>\`\n` +
                        `📌 **Tipos disponibles:** \`bienvenidas\`, \`solicitudes\`, \`aprobados\`, \`denegados\`, \`entrevistas\`, \`streampanel\`, \`streamaviso\`, \`status\`, \`normativas\`, \`tickets\`, \`general\`, \`valoraciones\`, \`sanciones\`\n` +
                        `*Ejemplo:* \`!setcanal bienvenidas #bienvenida\``
                });
            }

            const channelIdMatch = rawTarget.trim().match(/<#(\d{17,20})>|^(\d{17,20})$/);
            const channelId = channelIdMatch ? (channelIdMatch[1] || channelIdMatch[2]) : rawTarget.trim().replace(/[^0-9]/g, '');

            if (!channelId || !/^\d{17,20}$/.test(channelId)) {
                return message.reply({ content: '❌ No se pudo detectar una ID numérica o canal válido de Discord.' });
            }

            const channelKeyMap = {
                'bienvenida': 'CHANNEL_BIENVENIDAS_ID',
                'bienvenidas': 'CHANNEL_BIENVENIDAS_ID',
                'welcome': 'CHANNEL_BIENVENIDAS_ID',
                'welcomes': 'CHANNEL_BIENVENIDAS_ID',
                'solicitudes': 'CHANNEL_SOLICITUDES_ID',
                'solicitud': 'CHANNEL_SOLICITUDES_ID',
                'aprobados': 'CHANNEL_APROBADOS_ID',
                'aprobado': 'CHANNEL_APROBADOS_ID',
                'denegados': 'CHANNEL_DENEGADOS_ID',
                'denegado': 'CHANNEL_DENEGADOS_ID',
                'entrevistas': 'CHANNEL_ENTREVISTAS_ID',
                'entrevista': 'CHANNEL_ENTREVISTAS_ID',
                'fichas': 'CHANNEL_ENTREVISTAS_ID',
                'fichas-voz': 'CHANNEL_ENTREVISTAS_ID',
                'voz': 'CHANNEL_ENTREVISTAS_ID',
                'streampanel': 'CHANNEL_STREAM_PANEL_ID',
                'panelstream': 'CHANNEL_STREAM_PANEL_ID',
                'panel-stream': 'CHANNEL_STREAM_PANEL_ID',
                'streamaviso': 'CHANNEL_STREAMERS_ID',
                'streamers': 'CHANNEL_STREAMERS_ID',
                'streamer': 'CHANNEL_STREAMERS_ID',
                'directos': 'CHANNEL_STREAMERS_ID',
                'status': 'CHANNEL_STATUS_ID',
                'estado': 'CHANNEL_STATUS_ID',
                'normativas': 'CHANNEL_NORMATIVAS_ID',
                'tickets': 'CHANNEL_TICKETS_ID',
                'ticket': 'CHANNEL_TICKETS_ID',
                'general': 'CHANNEL_GENERAL_ID',
                'valpanel': 'CHANNEL_VALORACION_PANEL_ID',
                'valoracionpanel': 'CHANNEL_VALORACION_PANEL_ID',
                'panelvaloracion': 'CHANNEL_VALORACION_PANEL_ID',
                'valoraciones': 'CHANNEL_VALORACIONES_ID',
                'valoracion': 'CHANNEL_VALORACIONES_ID',
                'sanciones': 'CHANNEL_SANCIONES_ID',
                'sancion': 'CHANNEL_SANCIONES_ID',
                'eventos': 'CHANNEL_EVENTOS_ID',
                'evento': 'CHANNEL_EVENTOS_ID',
                'paneleventos': 'CHANNEL_EVENTOS_PANEL_ID',
                'panelevento': 'CHANNEL_EVENTOS_PANEL_ID',
                'panel-eventos': 'CHANNEL_EVENTOS_PANEL_ID',
                'panel-evento': 'CHANNEL_EVENTOS_PANEL_ID',
                'consultas': 'CHANNEL_CONSULTAS_STAFF_ID',
                'consulta': 'CHANNEL_CONSULTAS_STAFF_ID',
                'consultasstaff': 'CHANNEL_CONSULTAS_STAFF_ID',
                'consultas-staff': 'CHANNEL_CONSULTAS_STAFF_ID',
                'consultas2': 'CHANNEL_CONSULTAS_USERS_ID',
                'consulta2': 'CHANNEL_CONSULTAS_USERS_ID',
                'consultasusers': 'CHANNEL_CONSULTAS_USERS_ID',
                'consultas-users': 'CHANNEL_CONSULTAS_USERS_ID',
                'consultasusuario': 'CHANNEL_CONSULTAS_USERS_ID',
                'consultasusuarios': 'CHANNEL_CONSULTAS_USERS_ID',
                'consultas-usuarios': 'CHANNEL_CONSULTAS_USERS_ID',
                'consultascomunidad': 'CHANNEL_CONSULTAS_USERS_ID',
                'logsconsultas': 'CHANNEL_CONSULTAS_LOGS_ID',
                'logs-consultas': 'CHANNEL_CONSULTAS_LOGS_ID',
                'consultaslogs': 'CHANNEL_CONSULTAS_LOGS_ID',
                'consultas-logs': 'CHANNEL_CONSULTAS_LOGS_ID'
            };

            const configKey = channelKeyMap[tipo];
            if (!configKey) {
                return message.reply({
                    content: `❌ Tipo de canal no válido: \`${tipo}\`.\nOpciones: \`bienvenidas\`, \`solicitudes\`, \`aprobados\`, \`denegados\`, \`entrevistas\`, \`streampanel\`, \`streamaviso\`, \`status\`, \`normativas\`, \`tickets\`, \`general\`, \`valoraciones\`, \`sanciones\`, \`eventos\`, \`paneleventos\`, \`consultas\`, \`consultas2\``
                });
            }

            await updateConfig(configKey, channelId, message.guild?.id);

            // Si se cambió el canal del panel de directos en el servidor principal, actualizarlo
            if (configKey === 'CHANNEL_STREAM_PANEL_ID' && guildManager.isPrimaryGuild(message.guild?.id)) {
                ensureStreamPanel().catch(() => { });
            }

            // Si se cambió el canal de estado en el servidor principal, actualizar panel
            if (configKey === 'CHANNEL_STATUS_ID' && guildManager.isPrimaryGuild(message.guild?.id)) {
                updateChannelStatusPanel().catch(() => { });
            }

            const gVis = guildManager.resolveGuildVisuals(message.guild?.id);
            return message.reply({
                content: `✅ **Canal actualizado en \`${gVis.name}\`:**\n⚙️ **Ajuste:** \`${configKey}\`\n📍 **Nuevo Canal:** <#${channelId}> (\`${channelId}\`)`
            });
        }

        // 3. COMANDO PARA CAMBIAR ROLES (!setrol <tipo> <@rol o ID>)
        if (command === '!setrol') {
            if (!isBotOwner(message.author.id)) {
                return sendDeniedAccessMessage(message);
            }

            const tipo = (args[1] || '').toLowerCase();
            const rawTarget = args[2];

            if (!tipo || !rawTarget) {
                return message.reply({
                    content: `❌ **Uso:** \`!setrol <staff|streamer> <@rol o ID>\`\n*Ejemplo:* \`!setrol staff @Staff\``
                });
            }

            const roleIdMatch = rawTarget.match(/<@&(\d+)>|(\d+)/);
            const roleId = roleIdMatch ? (roleIdMatch[1] || roleIdMatch[2]) : null;

            if (!roleId) {
                return message.reply({ content: '❌ No se pudo detectar un rol o ID válido.' });
            }

            let configKey = '';
            if (['staff', 'admin', 'moderador'].includes(tipo)) configKey = 'ROLE_STAFF_ID';
            else if (['streamer', 'streamers', 'creador'].includes(tipo)) configKey = 'ROLE_STREAMER_ID';
            else {
                return message.reply({ content: '❌ Tipo de rol inválido. Usa `staff` o `streamer`.' });
            }

            await updateConfig(configKey, roleId, message.guild?.id);

            return message.reply({
                content: `✅ **Rol actualizado en este servidor:**\n⚙️ **Ajuste:** \`${configKey}\`\n🛡️ **Nuevo Rol:** <@&${roleId}> (\`${roleId}\`)`
            });
        }

        // 4. COMANDO PARA CAMBIAR IP DEL SERVIDOR FIVEM (!setip <ip:puerto>)
        if (command === '!setip') {
            if (!isBotOwner(message.author.id)) {
                return sendDeniedAccessMessage(message);
            }

            const newIp = args[1];
            if (!newIp) {
                return message.reply({ content: '❌ **Uso:** `!setip <ip:puerto>` (Ej: `!setip 185.230.52.246:30120`)' });
            }

            await updateConfig('FIVEM_SERVER_IP', newIp, message.guild?.id);
            return message.reply({
                content: `✅ **IP de FiveM actualizada en este servidor:** \`${newIp}\``
            });
        }

        // 5. COMANDO PARA CAMBIAR CÓDIGO CFX (!setcfx <codigo>)
        if (command === '!setcfx') {
            if (!isBotOwner(message.author.id)) {
                return sendDeniedAccessMessage(message);
            }

            const newCfx = args[1];
            if (!newCfx) {
                return message.reply({ content: '❌ **Uso:** `!setcfx <codigo>` (Ej: `!setcfx 7b97gmr`)' });
            }

            await updateConfig('FIVEM_CFX_CODE', newCfx, message.guild?.id);
            return message.reply({
                content: `✅ **Código CFX actualizado en este servidor:** \`${newCfx}\``
            });
        }

        // 5.1 MULTI-SERVIDOR: !setnombre <Nombre Oficial del Servidor>
        if (['!setnombre', '!setmarca', '!setserver'].includes(command)) {
            if (!isBotOwner(message.author.id)) return sendDeniedAccessMessage(message);
            const newName = args.slice(1).join(' ').trim();
            if (!newName) return message.reply('❌ **Uso:** `!setnombre <Nombre de tu servidor>` (Ej: `!setnombre MADRID RP`)');
            await updateConfig('BRAND_NAME', newName, message.guild?.id);
            if (message.guild?.members?.me?.permissions?.has('ChangeNickname')) {
                await message.guild.members.me.setNickname(newName.slice(0, 32)).catch(() => {});
            }
            return message.reply(`✅ **Nombre oficial y apodo del bot actualizados solo en este servidor:** \`${newName}\``);
        }

        // 5.1b MULTI-SERVIDOR: !setcarpeta <NombreCarpetaEnAssets> (Ej: !setcarpeta MadridRP -> lee assets/MadridRP/)
        if (['!setcarpeta', '!setassets', '!setfolder'].includes(command)) {
            if (!isBotOwner(message.author.id)) return sendDeniedAccessMessage(message);
            const folderName = args.slice(1).join(' ').trim();
            if (!folderName) return message.reply('❌ **Uso:** `!setcarpeta <NombreCarpeta>` (Ej: `!setcarpeta MadridRP` para cargar logos y banners de `assets/MadridRP/`).');
            await updateConfig('ASSETS_FOLDER', folderName, message.guild?.id);
            const exists = fs.existsSync(path.join(__dirname, 'assets', folderName));
            return message.reply(
                `✅ **Carpeta de imágenes asignada a este servidor:** \`assets/${folderName}/\`\n` +
                (exists ? '🟢 Carpeta detectada correctamente en el proyecto.' : '⚠️ Aún no existe en GitHub: recuerda subir la carpeta `assets/' + folderName + '/` con `logo.png` y tus banners.')
            );
        }

        // 5.2 MULTI-SERVIDOR: !setcolor <#HEX>
        if (command === '!setcolor') {
            if (!isBotOwner(message.author.id)) return sendDeniedAccessMessage(message);
            const hex = (args[1] || '').trim();
            if (!/^#[0-9a-f]{6}$/i.test(hex)) return message.reply('❌ **Uso:** `!setcolor #FF002E` (código HEX válido de 6 caracteres).');
            await updateConfig('BRAND_COLOR', hex.toUpperCase(), message.guild?.id);
            return message.reply(`✅ **Color principal actualizado solo en este servidor:** \`${hex.toUpperCase()}\``);
        }

        // 5.3 MULTI-SERVIDOR: !setlogo <URL o adjunta imagen>
        if (command === '!setlogo') {
            if (!isBotOwner(message.author.id)) return sendDeniedAccessMessage(message);
            const url = message.attachments.first()?.url || args[1];
            if (!url || !/^https?:\/\//i.test(url)) {
                return message.reply('❌ **Uso:** `!setlogo <URL de imagen>` o escribe `!setlogo` adjuntando directamente el archivo del logo.');
            }
            await updateConfig('LOGO_URL', url, message.guild?.id);
            return message.reply(`✅ **Logo privado guardado solo para este servidor.** Todos los paneles y bienvenidas de este Discord usarán este logo.`);
        }

        // 5.4 MULTI-SERVIDOR: !setbanner <tipo> <URL o adjunta imagen>
        if (command === '!setbanner') {
            if (!isBotOwner(message.author.id)) return sendDeniedAccessMessage(message);
            const tipo = (args[1] || '').toLowerCase();
            const info = guildManager.BANNER_TYPES[tipo];
            if (!info) {
                return message.reply('❌ **Uso:** `!setbanner <directos|eventos|valoraciones|sanciones|plantillas|bienvenida|consultas|aprobado|denegado|tops> <URL o adjunta imagen>`');
            }
            const url = message.attachments.first()?.url || args[2];
            if (!url || !/^https?:\/\//i.test(url)) {
                return message.reply(`❌ Adjunta una imagen o pega una URL válida después de \`!setbanner ${tipo}\`.`);
            }
            await updateConfig(info.key, url, message.guild?.id);
            return message.reply(`✅ **Banner \`${tipo}\` guardado en privado solo para este servidor.**`);
        }

        // 5.5 MULTI-SERVIDOR: !verconfig (Ver perfil aislado del servidor actual)
        if (['!verconfig', '!miconfig', '!serverconfig'].includes(command)) {
            if (!isBotOwner(message.author.id)) return sendDeniedAccessMessage(message);
            const v = guildManager.resolveGuildVisuals(message.guild?.id);
            const c = v.config;
            const fmtCh = (id) => id ? `<#${id}>` : '`No configurado`';
            const emb = new EmbedBuilder()
                .setColor(v.color)
                .setAuthor({ name: `CONFIGURACIÓN PRIVADA • ${v.name}`, iconURL: v.logoUrl })
                .setThumbnail(v.logoUrl)
                .setTitle(`⚙️ Perfil de ${message.guild?.name || v.name}`)
                .setDescription(
                    `🏷️ **Marca:** \`${v.name}\` • **Color:** \`${v.colorHex}\` • **Tipo:** ${v.isPrimary ? '`Servidor Principal`' : '`Servidor Independiente`'}\n\n` +
                    `🟣 **Directos:** Panel ${fmtCh(c.CHANNEL_STREAM_PANEL_ID)} | Avisos ${fmtCh(c.CHANNEL_STREAMERS_ID)}\n` +
                    `🎉 **Eventos:** Panel ${fmtCh(c.CHANNEL_EVENTOS_PANEL_ID)} | Canal 1 ${fmtCh(c.CHANNEL_EVENTOS_ID)} | Canal 2 ${fmtCh(c.CHANNEL_EVENTOS_2_ID)}\n` +
                    `⚖️ **Sanciones:** Panel ${fmtCh(c.CHANNEL_SANCIONES_PANEL_ID)} | Actas ${fmtCh(c.CHANNEL_SANCIONES_ID)}\n` +
                    `⭐ **Valoraciones:** Panel ${fmtCh(c.CHANNEL_VALORACION_PANEL_ID)} | Reseñas ${fmtCh(c.CHANNEL_VALORACIONES_ID)}\n` +
                    `🧠 **Consultas IA:** Staff ${fmtCh(c.CHANNEL_CONSULTAS_STAFF_ID)} | Usuarios ${fmtCh(c.CHANNEL_CONSULTAS_USERS_ID)} | Logs ${fmtCh(c.CHANNEL_CONSULTAS_LOGS_ID)}\n` +
                    `👋 **Bienvenidas:** ${fmtCh(c.CHANNEL_BIENVENIDAS_ID)} | **General:** ${fmtCh(c.CHANNEL_GENERAL_ID)} | **Tickets:** ${fmtCh(c.CHANNEL_TICKETS_ID)}\n\n` +
                    `💡 *Comandos exclusivos de este servidor:* \`!setnombre\`, \`!setcolor\`, \`!setlogo\`, \`!setbanner\`, \`!setcanal\`, \`!setrol\`.`
                )
                .setTimestamp();
            return message.reply({ embeds: [emb], files: v.files });
        }

        // 6. COMANDO PARA REINICIAR / REENVIAR PANELES (!reiniciar-paneles)
        if (['!reiniciar-paneles', '!recargar-paneles'].includes(command)) {
            const isOwner = isBotOwner(message.author.id);
            const isAdmin = message.member && message.member.permissions.has('Administrator');
            if (!isOwner && !isAdmin) {
                return sendDeniedAccessMessage(message);
            }

            const gIdPan = message.guild?.id;
            const vPan = guildManager.resolveGuildVisuals(gIdPan);
            const cfgPan = vPan.config || botConfig;
            const pMsg = await message.reply({ content: `🔄 **Reenviando y actualizando los paneles automáticos de ${vPan.name}...**` }).catch(() => null);

            // 1. Panel de Directos / Streamers
            if (cfgPan.CHANNEL_STREAM_PANEL_ID) await ensureStreamPanel(cfgPan.CHANNEL_STREAM_PANEL_ID, gIdPan).catch(() => { });

            // 2. Panel de Estado FiveM (solo principal)
            if (guildManager.isPrimaryGuild(gIdPan) && cfgPan.CHANNEL_STATUS_ID) await updateChannelStatusPanel().catch(() => { });

            // 3. Panel de Tops Staff
            await updateStaffTopRankingPanel(gIdPan).catch(() => { });

            // 4. Panel de Valoraciones Staff (si está configurado)
            if (cfgPan.CHANNEL_VALORACION_PANEL_ID) {
                try {
                    const vChannel = message.guild.channels.cache.get(cfgPan.CHANNEL_VALORACION_PANEL_ID) || await client.channels.fetch(cfgPan.CHANNEL_VALORACION_PANEL_ID).catch(() => null);
                    if (vChannel) {
                        const embed = buildStaffRatingPanelEmbed(gIdPan);
                        const row = buildStaffRatingPanelRow();
                        const files = guildManager.resolveGuildVisuals(gIdPan, 'valoraciones').files;
                        await vChannel.send({ embeds: [embed], components: [row], files }).catch(() => { });
                    }
                } catch (e) { }
            }

            // 5. Panel de Eventos (si está configurado)
            if (cfgPan.CHANNEL_EVENTOS_PANEL_ID) {
                try {
                    const eChannel = message.guild.channels.cache.get(cfgPan.CHANNEL_EVENTOS_PANEL_ID) || await client.channels.fetch(cfgPan.CHANNEL_EVENTOS_PANEL_ID).catch(() => null);
                    if (eChannel) {
                        const embed = buildEventosPanelEmbed(gIdPan);
                        const row = buildEventosPanelRow();
                        const files = guildManager.resolveGuildVisuals(gIdPan, 'eventos').files;
                        await eChannel.send({ embeds: [embed], components: [row], files }).catch(() => { });
                    }
                } catch (e) { }
            }

            if (pMsg) await pMsg.edit({ content: `✅ **¡Todos los paneles de ${vPan.name} han sido actualizados con éxito!**` }).catch(() => { });
            return;
        }

        // 7. COMANDO PARA EDITAR MENSAJES HISTÓRICOS (!reiniciar-mensajes)
        // Busca todos los mensajes enviados por el bot en los canales de texto accesibles
        // y reemplaza cualquier mención de SPAIN RP por VALLECAS RP (omitiendo mensajes de bienvenida)
        if (['!reiniciar-mensajes', '!editarmensajes', '!editar-mensajes'].includes(command)) {
            const isOwner = isBotOwner(message.author.id);
            const isAdmin = message.member && message.member.permissions.has('Administrator');
            if (!isOwner && !isAdmin) {
                return sendDeniedAccessMessage(message);
            }

            const statusMsg = await message.reply({
                content: '⏳ **Iniciando barrido para editar mensajes enviados por el bot...**\n*Buscando y actualizando cualquier referencia a SPAIN RP por VALLECAS RP y renovando el logo.*'
            }).catch(() => null);

            console.log(`🧹 [REINICIAR MENSAJES] Iniciado por ${message.author.tag} (${message.author.id})`);

            let totalEdited = 0;
            let scannedChannels = 0;
            let totalBotMessages = 0;

            const targetRegex = /SPAIN[\s_-]*RP|Spain[\s_-]*RP|SpainRP|spainrp/gi;
            const replaceWith = (match) => {
                if (match === match.toUpperCase()) return 'VALLECAS RP';
                if (match.toLowerCase() === 'spainrp') return 'VallecasRP';
                return 'Vallecas RP';
            };

            function replaceString(str) {
                if (!str || typeof str !== 'string') return str;
                return str.replace(targetRegex, replaceWith);
            }

            function isWelcomeMessage(msg) {
                // Verificar si es el canal configurado de bienvenidas
                if (botConfig.CHANNEL_BIENVENIDAS_ID && msg.channelId === botConfig.CHANNEL_BIENVENIDAS_ID) {
                    return true;
                }
                const chName = (msg.channel?.name || '').toLowerCase();
                if (chName.includes('bienvenid') || chName.includes('welcome')) {
                    return true;
                }
                // Si el contenido o embeds son de bienvenida
                if (msg.content && /bienvenid/i.test(msg.content)) {
                    return true;
                }
                if (msg.embeds && msg.embeds.length > 0) {
                    for (const emb of msg.embeds) {
                        const t = (emb.title || '').toLowerCase();
                        const a = (emb.author?.name || '').toLowerCase();
                        const f = (emb.footer?.text || '').toLowerCase();
                        if (t.includes('bienvenid') || a.includes('bienvenid') || f.includes('bienvenida')) {
                            return true;
                        }
                    }
                }
                return false;
            }

            try {
                const textChannels = Array.from(message.guild.channels.cache.filter(ch =>
                    ch.isTextBased() &&
                    ch.viewable &&
                    ch.permissionsFor(message.guild.members.me)?.has(['ViewChannel', 'ReadMessageHistory'])
                ).values());

                for (const channel of textChannels) {
                    const chId = channel.id;
                    // Omitir por completo el canal de bienvenidas si está configurado
                    if (botConfig.CHANNEL_BIENVENIDAS_ID && chId === botConfig.CHANNEL_BIENVENIDAS_ID) {
                        continue;
                    }
                    const chName = (channel.name || '').toLowerCase();
                    if (chName.includes('bienvenid') || chName.includes('welcome')) {
                        continue;
                    }

                    scannedChannels++;
                    let lastId = null;
                    let channelDone = false;
                    let fetchCount = 0;

                    // Escanear hasta 500 mensajes por canal
                    while (!channelDone && fetchCount < 5) {
                        fetchCount++;
                        const options = { limit: 100 };
                        if (lastId) options.before = lastId;

                        const messages = await channel.messages.fetch(options).catch(() => null);
                        if (!messages || messages.size === 0) {
                            channelDone = true;
                            break;
                        }

                        lastId = messages.last()?.id;

                        for (const [, msg] of messages) {
                            if (msg.author.id !== client.user.id) continue;
                            if (msg.id === statusMsg?.id) continue;
                            if (isWelcomeMessage(msg)) continue;

                            totalBotMessages++;

                            let needsEdit = false;
                            let newContent = msg.content;
                            if (msg.content && targetRegex.test(msg.content)) {
                                targetRegex.lastIndex = 0;
                                newContent = replaceString(msg.content);
                                needsEdit = true;
                            }

                            const newEmbeds = [];
                            if (msg.embeds && msg.embeds.length > 0) {
                                for (const oldEmbed of msg.embeds) {
                                    const embedData = oldEmbed.toJSON();
                                    let embedChanged = false;

                                    if (embedData.title && targetRegex.test(embedData.title)) {
                                        targetRegex.lastIndex = 0;
                                        embedData.title = replaceString(embedData.title);
                                        embedChanged = true;
                                    }
                                    if (embedData.description && targetRegex.test(embedData.description)) {
                                        targetRegex.lastIndex = 0;
                                        embedData.description = replaceString(embedData.description);
                                        embedChanged = true;
                                    }
                                    if (embedData.author && embedData.author.name && targetRegex.test(embedData.author.name)) {
                                        targetRegex.lastIndex = 0;
                                        embedData.author.name = replaceString(embedData.author.name);
                                        embedChanged = true;
                                    }
                                    if (embedData.footer && embedData.footer.text && targetRegex.test(embedData.footer.text)) {
                                        targetRegex.lastIndex = 0;
                                        embedData.footer.text = replaceString(embedData.footer.text);
                                        embedChanged = true;
                                    }
                                    if (Array.isArray(embedData.fields)) {
                                        for (const field of embedData.fields) {
                                            if (field.name && targetRegex.test(field.name)) {
                                                targetRegex.lastIndex = 0;
                                                field.name = replaceString(field.name);
                                                embedChanged = true;
                                            }
                                            if (field.value && targetRegex.test(field.value)) {
                                                targetRegex.lastIndex = 0;
                                                field.value = replaceString(field.value);
                                                embedChanged = true;
                                            }
                                        }
                                    }

                                    // Si el embed tiene thumbnail o avatar de logo.png, marcarlo para actualizar siempre con la nueva imagen
                                    const strEmbed = JSON.stringify(embedData);
                                    if (strEmbed.includes('logo.png') || strEmbed.includes('attachment://')) {
                                        embedChanged = true;
                                    }

                                    if (embedChanged) {
                                        needsEdit = true;
                                        newEmbeds.push(EmbedBuilder.from(embedData));
                                    } else {
                                        newEmbeds.push(EmbedBuilder.from(embedData));
                                    }
                                }
                            }

                            if (needsEdit) {
                                try {
                                    const logoPath = getLogoPath();
                                    const editPayload = {
                                        content: newContent,
                                        embeds: newEmbeds.length > 0 ? newEmbeds : undefined
                                    };
                                    // Adjuntar el archivo nuevo logo.png si los embeds lo usan
                                    if (fs.existsSync(logoPath) && newEmbeds.some(e => JSON.stringify(e.data || e).includes('logo.png'))) {
                                        editPayload.files = [new AttachmentBuilder(logoPath, { name: 'logo.png' })];
                                    }
                                    await msg.edit(editPayload);
                                    totalEdited++;
                                    // Pequeña pausa para evitar rate limit
                                    await new Promise(r => setTimeout(r, 600));
                                } catch (editErr) {
                                    console.error(`⚠️ Error al editar mensaje ${msg.id} en #${channel.name}:`, editErr.message);
                                }
                            }
                        }

                        if (messages.size < 100) {
                            channelDone = true;
                        }
                    }
                }

                const resultText = `✅ **¡Barrido completado con éxito!**\n\n` +
                    `📊 **Resumen:**\n` +
                    `> • 📁 Canales revisados: \`${scannedChannels}\`\n` +
                    `> • 🤖 Mensajes del bot inspeccionados: \`${totalBotMessages}\`\n` +
                    `> • ✏️ Mensajes y paneles actualizados con nuevo logo y texto: \`${totalEdited}\`\n` +
                    `> • 🚫 Las bienvenidas han sido conservadas intactas.`;

                if (statusMsg) {
                    await statusMsg.edit({ content: resultText }).catch(() => { });
                } else {
                    await message.channel.send({ content: resultText }).catch(() => { });
                }
            } catch (err) {
                console.error('❌ Error en comando !reiniciar-mensajes:', err);
                if (statusMsg) {
                    await statusMsg.edit({ content: `❌ Error durante el barrido de edición: ${err.message}` }).catch(() => { });
                }
            }
            return;
        }

        // ----------------------------------------------------
        // COMANDO DE TESTING: !test-ia <texto> / !analizar-ia (Audita cualquier texto para el Staff)
        // ----------------------------------------------------
        if (['!test-ia', '!analizar-ia', '!check-ia', '!auditoria-ia'].includes(command)) {
            let textToAnalyze = args.slice(1).join(' ').trim();

            // Si respondió a un mensaje con !test-ia, analizar el texto del mensaje respondido
            if (!textToAnalyze && message.reference && message.reference.messageId) {
                try {
                    const repliedMsg = await message.channel.messages.fetch(message.reference.messageId);
                    if (repliedMsg) {
                        textToAnalyze = repliedMsg.content || '';
                        if (repliedMsg.embeds && repliedMsg.embeds.length > 0) {
                            textToAnalyze += ' ' + repliedMsg.embeds.map(e => `${e.title || ''} ${e.description || ''}`).join(' ');
                        }
                    }
                } catch (e) { }
            }

            if (!textToAnalyze) {
                return message.reply({
                    content: `🤖 **Uso:** \`!test-ia <texto>\` o responde a un mensaje con \`!test-ia\``
                });
            }

            const analysis = await analyzeTextForAI(textToAnalyze);
            const bar = buildProgressBar(analysis.aiScore, 10);

            let embedColor = 0x2ECC71; // Verde (Humano)
            if (analysis.aiScore >= 75) embedColor = 0xE74C3C; // Rojo (IA)
            else if (analysis.aiScore >= 40) embedColor = 0xF1C40F; // Amarillo (Duda)

            const logoPath = getLogoPath();
            const files = [];
            let iconURL = client.user.displayAvatarURL();
            if (fs.existsSync(logoPath)) {
                files.push(new AttachmentBuilder(logoPath, { name: 'logo.png' }));
                iconURL = 'attachment://logo.png';
            }

            let testDesc1 = `👤 **Solicitante:** ${message.author}\n` +
                `📊 **Probabilidad IA:** ${analysis.statusEmoji} \`${analysis.aiScore}%\` \`[${bar}]\`\n` +
                `🧠 **Motor Local:** 🤖 \`${analysis.localAiScore}% IA\` • 👤 \`${analysis.localHumanScore}% Humano\`\n` +
                `📄 **Diagnóstico:** ${analysis.statusLabel}`;

            if (analysis.detectedPatterns && analysis.detectedPatterns.length > 0) {
                testDesc1 += `\n🔍 **Patrones:** \`${analysis.detectedPatterns.join(' • ')}\``;
            }

            const testEmbed = new EmbedBuilder()
                .setColor(embedColor)
                .setAuthor({ name: 'AUDITORÍA DE WHITELIST • VALLECAS RP', iconURL })
                .setDescription(testDesc1);

            return message.reply({ embeds: [testEmbed], files });
        }

        // ----------------------------------------------------
        // COMANDO DE TESTING: !test-ia (Audita automáticamente sin rellenar nada o con texto propio)
        // ----------------------------------------------------
        if (['!test-ia', '!analizar-ia', '!check-ia', '!auditoria-ia'].includes(command)) {
            let textToAnalyze = args.slice(1).join(' ').trim();

            // Si respondió a un mensaje con !test-ia, analizar el texto del mensaje respondido
            if (!textToAnalyze && message.reference && message.reference.messageId) {
                try {
                    const repliedMsg = await message.channel.messages.fetch(message.reference.messageId);
                    if (repliedMsg) {
                        textToAnalyze = repliedMsg.content || '';
                        if (repliedMsg.embeds && repliedMsg.embeds.length > 0) {
                            textToAnalyze += ' ' + repliedMsg.embeds.map(e => `${e.title || ''} ${e.description || ''}`).join(' ');
                        }
                    }
                } catch (e) { }
            }

            // Si no escribió ningún texto, usar historia de prueba automática
            if (!textToAnalyze) {
                textToAnalyze = 'Desde temprana edad creció en un barrio humilde forjando su propio destino a pesar de las adversidades en busca de un nuevo comienzo y de nuevas oportunidades.';
            }

            const analysis = await analyzeTextForAI(textToAnalyze);
            const bar = buildProgressBar(analysis.aiScore, 10);

            let embedColor = 0x2ECC71; // Verde (Humano)
            if (analysis.aiScore >= 75) embedColor = 0xE74C3C; // Rojo (IA)
            else if (analysis.aiScore >= 40) embedColor = 0xF1C40F; // Amarillo (Duda)

            const logoPath = getLogoPath();
            const files = [];
            let iconURL = client.user.displayAvatarURL();
            if (fs.existsSync(logoPath)) {
                files.push(new AttachmentBuilder(logoPath, { name: 'logo.png' }));
                iconURL = 'attachment://logo.png';
            }

            let testDesc = `👤 **Solicitante:** ${message.author}\n` +
                `📊 **Probabilidad IA:** ${analysis.statusEmoji} \`${analysis.aiScore}%\` \`[${bar}]\`\n` +
                `🧠 **Motor Local:** 🤖 \`${analysis.localAiScore}% IA\` • 👤 \`${analysis.localHumanScore}% Humano\`\n` +
                `📄 **Diagnóstico:** ${analysis.statusLabel}`;

            if (analysis.detectedPatterns && analysis.detectedPatterns.length > 0) {
                testDesc += `\n🔍 **Patrones:** \`${analysis.detectedPatterns.join(' • ')}\``;
            }

            if (analysis.quality && analysis.quality.qualityNotes && analysis.quality.qualityNotes.length > 0) {
                testDesc += `\n📝 **Revisión Narrativa:** ⚠️ \`${analysis.quality.qualityNotes.join(' • ')}\``;
            }

            const testEmbed = new EmbedBuilder()
                .setColor(embedColor)
                .setAuthor({ name: 'AUDITORÍA DE WHITELIST • VALLECAS RP', iconURL })
                .setDescription(testDesc);

            return message.reply({ embeds: [testEmbed], files });
        }

        // ----------------------------------------------------
        // COMANDO DE TESTING: !simular (Simula la Solicitud de WL completa + Tarjeta de Auditoría de IA)
        // ----------------------------------------------------
        if (message.content.startsWith('!simular-pendiente') || message.content.startsWith('!simular')) {
            const mentionedUser = message.mentions.users.first() || message.author;
            const isHumanMode = message.content.toLowerCase().includes('humano') || message.content.toLowerCase().includes('real');

            let sampleRole = isHumanMode
                ? 'HACER DE VIDA REAL EN POCAS PALABRAS E INTERPRETAR A MI PERSONAJE'
                : 'Interpretar un personaje ficticio siguiendo situaciones de la vida real con coherencia y respeto al entorno de la ciudad.';

            let sampleVida = isHumanMode
                ? 'VALORAR MI VIDA HACER COMO QUE ME DA MIEDO Y LLEVAR EL ROL BIEN Y NO HACER LOCURAS'
                : 'Poner la integridad de mi personaje por encima de cualquier posesión material, cooperando si me apuntan con un arma de fuego.';

            let sampleHistory = isHumanMode
                ? 'ME LLAMO JOSE VENGO DE UNA FAMILIA HUMILDE EN MI CIUDAD PERO AL CABO DE LOS AÑOS TUVE QUE APRENDER A GANARME LA VIDA YO SOLO JUNTO A MIS HERMANOS PORQUE NO HABIA CURRO Y DECIDIMOS MUDARNOS PARA EMPRENDER EN TALLERES Y SALIR ADELANTE CON RESPETO.'
                : 'Desde temprana edad, creció en un barrio humilde y conflictivo de la ciudad. A pesar de las adversidades y dificultades que la vida le tenía preparadas, siempre supo que debía forjar su propio destino con una mezcla de determinación y resiliencia en busca de un nuevo comienzo y de nuevas oportunidades.';

            // 1. Crear el Embed de la Solicitud de Whitelist (Estilo King / Formulario)
            const embedSolicitudWL = new EmbedBuilder()
                .setColor(0xF1C40F) // Amarillo Pendiente
                .setTitle('📋 Whitelist Solicitud Pendiente')
                .setDescription(
                    `**Solicitante:** <@${mentionedUser.id}> ha enviado una solicitud para 📋 **Whitelist**.\n\n` +
                    `🎭 **¿QUÉ ES EL ROL?**\n${sampleRole}\n\n` +
                    `❤️ **VALORACIÓN DE VIDA**\n${sampleVida}\n\n` +
                    `💀 **VIDA ÚNICA - MUERTE PERMANENTE PKT**\nSI ENTIENDO\n\n` +
                    `📖 **HISTORIA DE TU PERSONAJE OBLIGATORIO**\n${sampleHistory}\n\n` +
                    `🪪 **DATOS OOC DEL JUGADOR OBLIGATORIO**\nJOSE 19 AÑOS ESPAÑA\n\n` +
                    `────────────────────────────\n` +
                    `**Solicitante:** <@${mentionedUser.id}>\n` +
                    `**Decisión:** \`🟡 Pendiente\`\n` +
                    `**Enviada El:** ${new Date().toLocaleDateString()} ${new Date().toLocaleTimeString().slice(0, 5)}`
                );

            // 2. Analizar la historia con las 4 capas de IA
            const analysis = await analyzeTextForAI(sampleHistory);
            const bar = buildProgressBar(analysis.aiScore, 10);

            let embedColor = 0x2ECC71; // Verde
            if (analysis.aiScore >= 75) embedColor = 0xE74C3C; // Rojo
            else if (analysis.aiScore >= 40) embedColor = 0xF1C40F; // Amarillo

            const logoPath = getLogoPath();
            const files = [];
            let iconURL = client.user.displayAvatarURL();
            if (fs.existsSync(logoPath)) {
                files.push(new AttachmentBuilder(logoPath, { name: 'logo.png' }));
                iconURL = 'attachment://logo.png';
            }

            let simDesc = `👤 **Solicitante:** <@${mentionedUser.id}>\n` +
                `📊 **Probabilidad IA:** ${analysis.statusEmoji} \`${analysis.aiScore}%\` \`[${bar}]\`\n` +
                `🧠 **Motor Local:** 🤖 \`${analysis.localAiScore}% IA\` • 👤 \`${analysis.localHumanScore}% Humano\`\n` +
                `📄 **Diagnóstico:** ${analysis.statusLabel}`;

            if (analysis.detectedPatterns && analysis.detectedPatterns.length > 0) {
                simDesc += `\n🔍 **Patrones:** \`${analysis.detectedPatterns.join(' • ')}\``;
            }

            // 3. Crear la tarjeta de auditoría compacta
            const embedAuditoria = new EmbedBuilder()
                .setColor(embedColor)
                .setAuthor({ name: 'AUDITORÍA DE WHITELIST • VALLECAS RP', iconURL })
                .setDescription(simDesc);

            // Enviar ÚNICAMENTE la tarjeta de auditoría
            try {
                await message.channel.send({
                    embeds: [embedAuditoria],
                    files
                }).catch(async (errSend) => {
                    console.error('❌ [ERROR AL ENVIAR AUDITORÍA SIMULAR]:', errSend);
                    const safeAuditoria = EmbedBuilder.from(embedAuditoria).setAuthor({ name: 'AUDITORÍA DE WHITELIST • VALLECAS RP', iconURL: client.user.displayAvatarURL() });
                    await message.channel.send({ embeds: [safeAuditoria] }).catch(e2 => console.error('❌ [ERROR CRÍTICO AL ENVIAR AUDITORÍA]:', e2));
                });
            } catch (err) {
                console.error('❌ Error en comando !simular:', err);
            }
            return;
        }

        // ----------------------------------------------------
        // COMANDO DE RETROALIMENTACIÓN: !ia-stats (Muestra estadísticas de aprendizaje)
        // ----------------------------------------------------
        if (['!ia-stats', '!stats-ia', '!aprendizaje-ia'].includes(command)) {
            const data = getAiFeedbackData();
            const totalCliches = Object.keys(data.learnedClichés || {}).length;
            const totalHuman = Object.keys(data.learnedHumanPatterns || {}).length;

            return message.reply({
                content: `🧠 **ESTADÍSTICAS DEL MOTOR DE APRENDIZAJE Y RETROALIMENTACIÓN DE IA:**\n\n` +
                    `📊 **Muestras procesadas:** \`${data.totalSamples || 0}\`\n` +
                    `✅ **WLs Aprobadas analizadas:** \`${data.approvedSamples || 0}\`\n` +
                    `❌ **WLs Denegadas / IA analizadas:** \`${data.deniedSamples || 0}\`\n` +
                    `🤖 **Patrones/Clichés de IA aprendidos:** \`${totalCliches}\`\n` +
                    `👤 **Patrones de lenguaje humano aprendidos:** \`${totalHuman}\`\n\n` +
                    `✨ *El bot calibra automáticamente su puntuación con cada solicitud decidida por el Staff.*`
            });
        }

        // ----------------------------------------------------
        // COMANDO DE RETROALIMENTACIÓN: !scan-historial [limite] (Aprende del historial existente)
        // ----------------------------------------------------
        if (['!scan-historial', '!escanear-historial', '!aprender-historial'].includes(command)) {
            const targetChannel = message.mentions.channels.first() || message.channel;
            const limit = Math.min(parseInt(args[1], 10) || 50, 100);

            const statusMsg = await message.reply({
                content: `🔄 **Escaneando las últimas \`${limit}\` WLs en <#${targetChannel.id}> para auto-calibración...**`
            });

            try {
                const messages = await targetChannel.messages.fetch({ limit });
                let learnedCount = 0;

                for (const [, msg] of messages) {
                    let fullMsgText = `${msg.content || ''}\n`;
                    if (msg.embeds && msg.embeds.length > 0) {
                        for (const embed of msg.embeds) {
                            fullMsgText += `${embed.title || ''}\n${embed.description || ''}\n`;
                            if (embed.fields) {
                                for (const f of embed.fields) fullMsgText += `${f.name}: ${f.value}\n`;
                            }
                        }
                    }

                    const isAprob = /Aprobada|¡?WHITELIST APROBADA!?/i.test(fullMsgText);
                    const isDeneg = /Denegada|¡?WHITELIST DENEGADA!?/i.test(fullMsgText);

                    if (isAprob || isDeneg) {
                        const decision = isAprob ? 'APROBADA' : 'DENEGADA';
                        const userMatch = fullMsgText.match(/<@!?(\d{17,20})>/) || fullMsgText.match(/Solicitante[:\s*]+@?([^\n\r]+)/i);
                        const userKey = userMatch ? (userMatch[1] ? `<@${userMatch[1]}>` : `@${userMatch[1]}`) : `Historial_${msg.id}`;

                        registerFeedbackOutcome(userKey, decision, fullMsgText);
                        learnedCount++;
                    }
                }

                const data = getAiFeedbackData();
                return statusMsg.edit({
                    content: `✅ **¡Auto-calibración completada con éxito!**\n\n` +
                        `📥 **Mensajes analizados:** \`${learnedCount}\` formularios históricos.\n` +
                        `🤖 **Total patrones de IA calibrados:** \`${Object.keys(data.learnedClichés || {}).length}\`\n` +
                        `👤 **Total patrones humanos calibrados:** \`${Object.keys(data.learnedHumanPatterns || {}).length}\`\n` +
                        `🚀 *El motor ahora clasifica con precisión quirúrgica basada en el historial de VALLECAS RP.*`
                });
            } catch (err) {
                console.error('Error al escanear historial:', err);
                return statusMsg.edit({
                    content: `❌ Hubo un error al escanear el canal: ${err.message}`
                });
            }
        }

        // ----------------------------------------------------
        // COMANDO DE RETROALIMENTACIÓN: !reset-ia (Reinicia la memoria de aprendizaje)
        // ----------------------------------------------------
        if (command === '!reset-ia') {
            if (!isBotOwner(message.author.id)) {
                return sendDeniedAccessMessage(message);
            }

            saveAiFeedbackData({
                totalSamples: 0,
                approvedSamples: 0,
                deniedSamples: 0,
                learnedClichés: {},
                learnedHumanPatterns: {},
                samples: []
            });

            return message.reply({ content: '🧹 **Memoria de aprendizaje de IA reiniciada a valores base de fábrica.**' });
        }

        // ----------------------------------------------------
        // COMANDOS DE ENTREVISTAS DE VOZ POR IA: !entrevista / !fin-entrevista / !cancelar-entrevista
        // ----------------------------------------------------
        if (['!entrevista', '!entrevistar', '!iniciar-entrevista', '!audit-voz'].includes(command)) {
            const hasStaff = await isStaffMember(message.member, message.guild, message.author.id);
            if (!hasStaff) {
                return message.reply({ content: '❌ Solo los miembros de **Staff** o el **Creador** pueden iniciar entrevistas de voz.' });
            }

            const targetUser = message.mentions.users.first();
            if (!targetUser) {
                return message.reply({
                    content: `🎙️ **Uso:** \`!entrevista @usuario\`\n*Debes estar dentro de un canal de voz con el postulante.*`
                });
            }

            const voiceChannel = message.member?.voice?.channel;
            if (!voiceChannel) {
                return message.reply({
                    content: '❌ **Debes estar conectado a un canal de voz** para iniciar la auditoría de la entrevista.'
                });
            }

            if (activeVoiceInterviews.has(message.guild.id)) {
                return message.reply({
                    content: '⚠️ **Ya hay una entrevista de voz activa en este servidor.**\nUsa `!fin-entrevista` para finalizarla antes de iniciar otra.'
                });
            }

            try {
                const connection = joinVoiceChannel({
                    channelId: voiceChannel.id,
                    guildId: voiceChannel.guild.id,
                    adapterCreator: voiceChannel.guild.voiceAdapterCreator,
                    selfDeaf: false,
                    selfMute: false
                });

                // Truco oficial de Discord Voice Gateway:
                // Para que Discord envíe los paquetes UDP entrantes de audio de los usuarios,
                // el bot debe enviar al menos 1 frame de silencio Opus periódicamente.
                const silencePlayer = createAudioPlayer();
                class SilenceStream extends Readable {
                    _read() {
                        this.push(Buffer.from([0xF8, 0xFF, 0xFE]));
                    }
                }
                const silenceResource = createAudioResource(new SilenceStream(), { inputType: StreamType.Opus });
                silencePlayer.play(silenceResource);
                connection.subscribe(silencePlayer);

                const session = {
                    targetUserId: targetUser.id,
                    targetMention: `<@${targetUser.id}>`,
                    targetTag: targetUser.tag || targetUser.username,
                    staffId: message.author.id,
                    staffMention: `<@${message.author.id}>`,
                    channelId: message.channel.id,
                    voiceChannelId: voiceChannel.id,
                    startTime: Date.now(),
                    transcripts: [],
                    connection,
                    silencePlayer
                };

                activeVoiceInterviews.set(message.guild.id, session);

                // Suscripción al stream de voz del usuario entrevistado
                const receiver = connection.receiver;
                // Control de streams activos por usuario para no duplicar suscripciones de voz
                const activeUserStreams = new Set();

                const handleUserSpeaking = (userId) => {
                    // Si habla el bot, ignorar
                    if (userId === client.user.id) return;

                    // Si se especificó el postulante, escuchar solo al postulante
                    if (userId !== targetUser.id && userId === message.author.id) {
                        return; // Ignora al entrevistador
                    }

                    // Evitar duplicar listeners sobre el mismo usuario si ya está emitiendo
                    if (activeUserStreams.has(userId)) return;
                    activeUserStreams.add(userId);

                    const opusStream = receiver.subscribe(userId, {
                        end: {
                            behavior: EndBehaviorType.AfterSilence,
                            duration: 1200
                        }
                    });

                    const decoder = new prism.opus.Decoder({ rate: 48000, channels: 1, frameSize: 960 });
                    const pcmChunks = [];

                    opusStream.pipe(decoder);

                    decoder.on('data', (chunk) => {
                        pcmChunks.push(chunk);
                    });

                    decoder.on('end', async () => {
                        activeUserStreams.delete(userId);
                        if (pcmChunks.length === 0) return;
                        const pcmBuffer = Buffer.concat(pcmChunks);

                        // Filtrar ruidos cortos o respiraciones (< 8000 bytes ~ 0.2s)
                        if (pcmBuffer.length > 8000) {
                            const wavBuffer = pcmToWavBuffer(pcmBuffer, 48000, 1);
                            const text = await transcribeAudioBufferWithHF(wavBuffer);
                            if (text && text.trim().length > 1) {
                                const cleanText = text.trim();
                                console.log(`🎙️ [VOZ AUDITORÍA] "${cleanText}"`);
                                const active = activeVoiceInterviews.get(message.guild.id);
                                if (active && active.targetUserId === targetUser.id) {
                                    // Evitar insertar la misma frase duplicada si Whisper la capturó en cola
                                    if (active.transcripts.length === 0 || active.transcripts[active.transcripts.length - 1] !== cleanText) {
                                        active.transcripts.push(cleanText);
                                    }
                                }
                            }
                        }
                    });

                    decoder.on('error', () => {
                        activeUserStreams.delete(userId);
                    });
                    opusStream.on('error', () => {
                        activeUserStreams.delete(userId);
                    });
                };

                receiver.speaking.on('start', handleUserSpeaking);

                const logoPath = getLogoPath();
                const files = [];
                if (fs.existsSync(logoPath)) files.push(new AttachmentBuilder(logoPath, { name: 'logo.png' }));

                const startEmbed = new EmbedBuilder()
                    .setColor(0x3498DB) // Azul informativo
                    .setAuthor({
                        name: 'AUDITORÍA DE ENTREVISTAS POR VOZ • VALLECAS RP',
                        iconURL: fs.existsSync(logoPath) ? 'attachment://logo.png' : client.user.displayAvatarURL()
                    })
                    .setTitle('🎙️ Auditoría de Voz Iniciada en Tiempo Real')
                    .setDescription(
                        `👤 **Postulante:** <@${targetUser.id}>\n` +
                        `🛡️ **Entrevistador:** <@${message.author.id}>\n` +
                        `🔊 **Canal de Voz:** <#${voiceChannel.id}>\n\n` +
                        `⚡ *El bot está escuchando las respuestas del postulante en streaming en memoria RAM (0 MB guardados en disco).*`
                    )
                    .addFields(
                        {
                            name: '📋 ¿Cómo finalizar?',
                            value: 'Escribe **`!fin-entrevista`** cuando termines para recibir la tarjeta con la transcripción y el análisis de fluidez.'
                        },
                        {
                            name: '❌ ¿Cómo cancelar?',
                            value: 'Escribe **`!cancelar-entrevista`** o **`!salir-voz`** para salir del canal sin generar ficha.'
                        }
                    )
                    .setFooter({ text: 'VALLECAS RP • Speech-to-Text Whisper AI 100% Gratuito' })
                    .setTimestamp();

                return message.reply({ embeds: [startEmbed], files });
            } catch (vErr) {
                console.error('Error al conectar a voz:', vErr);
                activeVoiceInterviews.delete(message.guild.id);
                return message.reply({ content: `❌ Error al conectar al canal de voz: ${vErr.message}` });
            }
        }

        // Finalizar entrevista y generar tarjeta con transcripción y análisis
        if (['!fin-entrevista', '!terminar-entrevista', '!stop-entrevista'].includes(command)) {
            const hasStaff = await isStaffMember(message.member, message.guild, message.author.id);
            if (!hasStaff) {
                return message.reply({ content: '❌ Solo los miembros de **Staff** o el **Creador** pueden finalizar entrevistas.' });
            }

            const session = activeVoiceInterviews.get(message.guild.id);
            if (!session) {
                return message.reply({ content: '❌ **No hay ninguna entrevista de voz activa en este momento.**' });
            }

            // Desconectar al bot de voz
            try {
                if (session.connection) session.connection.destroy();
            } catch (e) { }

            const durationSec = Math.round((Date.now() - session.startTime) / 1000);
            const durationMin = Math.floor(durationSec / 60);
            const durationRemainSec = durationSec % 60;
            const durationStr = `${durationMin}m ${durationRemainSec}s`;

            const evaluation = evaluateVoiceInterviewContent(session.transcripts);
            activeVoiceInterviews.delete(message.guild.id);

            const logoPath = getLogoPath();
            const files = [];
            if (fs.existsSync(logoPath)) files.push(new AttachmentBuilder(logoPath, { name: 'logo.png' }));

            const resultEmbed = new EmbedBuilder()
                .setColor(0x2ECC71) // Verde
                .setAuthor({
                    name: 'FICHA DE AUDITORÍA ORAL • VALLECAS RP',
                    iconURL: fs.existsSync(logoPath) ? 'attachment://logo.png' : client.user.displayAvatarURL()
                })
                .setTitle('🎙️ Resumen de Entrevista de Voz Completada')
                .setDescription(
                    `👤 **Postulante:** ${session.targetMention}\n` +
                    `🛡️ **Entrevistador:** <@${message.author.id}>\n` +
                    `⏱️ **Duración:** \`${durationStr}\`\n` +
                    `📊 **Fluidez Oral:** ${evaluation.fluidezRating}\n` +
                    `💡 **Veredicto Sugerido:** \`${evaluation.recomendacion}\``
                )
                .addFields(
                    {
                        name: '🔍 Conceptos de Rol Identificados en Voz',
                        value: evaluation.conceptsFound.length > 0 ? evaluation.conceptsFound.map(c => `• \`${c}\``).join('\n') : '`Ninguno detectado con claridad`',
                        inline: false
                    },
                    {
                        name: '📝 Transcripción de Respuestas Orales',
                        value: evaluation.summaryText && evaluation.summaryText.trim().length > 0
                            ? `>>> *"${evaluation.summaryText}"*`
                            : '*No se capturaron frases audibles suficientes o el micrófono del usuario estaba silenciado.*',
                        inline: false
                    }
                )
                .setFooter({ text: 'VALLECAS RP • Ficha de auditoría 100% efímera (0 MB en disco)' })
                .setTimestamp();

            const targetFichasChannelId = botConfig.CHANNEL_ENTREVISTAS_ID;
            let targetChannel = message.channel;

            if (targetFichasChannelId) {
                const fetchedChan = await client.channels.fetch(targetFichasChannelId).catch(() => null);
                if (fetchedChan) {
                    targetChannel = fetchedChan;
                }
            }

            // Enviar el contenedor oficial con la ficha de auditoría oral
            const sentMsg = await targetChannel.send({
                content: `# 🎙️ ¡FICHA DE AUDITORÍA ORAL REGISTRADA!\n# Entrevista realizada a ${session.targetMention}`,
                embeds: [resultEmbed],
                files: files
            });

            // Si se envió a un canal de fichas diferente al chat actual, avisar al entrevistador
            if (targetFichasChannelId && targetFichasChannelId !== message.channel.id) {
                return message.reply({
                    content: `✅ **Entrevista de voz finalizada con éxito.**\n📋 La **Ficha de Auditoría Oral** ha sido registrada en el canal contenedor <#${targetFichasChannelId}>.`
                });
            }

            return;
        }

        // ----------------------------------------------------
        // SISTEMA INDEPENDIENTE: CONVERSACIÓN POR VOZ CON IA (!hablar, !conversar, !ia-voz)
        // ----------------------------------------------------
        if (['!hablar', '!conversar', '!ia-voz', '!charlar'].includes(command)) {
            const hasStaff = await isStaffMember(message.member, message.guild, message.author.id);
            if (!hasStaff) {
                return message.reply({ content: '❌ Solo los miembros de **Staff** o el **Creador** pueden iniciar conversaciones de voz con la IA.' });
            }

            const voiceChannel = message.member?.voice?.channel;
            if (!voiceChannel) {
                return message.reply({ content: '❌ **Debes estar conectado a un canal de voz** para hablar con la IA.' });
            }

            if (activeVoiceChats.has(message.guild.id) || activeVoiceInterviews.has(message.guild.id)) {
                return message.reply({ content: '⚠️ **El bot ya está ocupado en un canal de voz.** Usa `!callar` o `!salir-voz` para terminar la sesión actual.' });
            }

            try {
                const connection = joinVoiceChannel({
                    channelId: voiceChannel.id,
                    guildId: voiceChannel.guild.id,
                    adapterCreator: voiceChannel.guild.voiceAdapterCreator,
                    selfDeaf: false,
                    selfMute: false
                });

                const player = createAudioPlayer();
                connection.subscribe(player);

                // Frame de silencio Opus para mantener activo el socket UDP bidireccional de Discord
                class SilenceStream extends Readable {
                    _read() {
                        this.push(Buffer.from([0xF8, 0xFF, 0xFE]));
                    }
                }
                const silenceResource = createAudioResource(new SilenceStream(), { inputType: StreamType.Opus });
                player.play(silenceResource);

                const chatSession = {
                    userId: message.author.id,
                    userName: message.author.username,
                    channelId: message.channel.id,
                    connection,
                    player,
                    isResponding: false,
                    lastInteraction: 0, // Control de ventana de conversación activa
                    history: []
                };

                activeVoiceChats.set(message.guild.id, chatSession);

                const receiver = connection.receiver;
                const activeStreams = new Set();

                const handleVoiceChat = (userId) => {
                    if (userId === client.user.id) return;
                    if (chatSession.isResponding) return; // Si la IA está hablando, ignorar para no interrumpirse
                    if (activeStreams.has(userId)) return;
                    activeStreams.add(userId);

                    // Detección ultrarrápida: 550 ms de silencio para responder de inmediato al callarte
                    const opusStream = receiver.subscribe(userId, {
                        end: {
                            behavior: EndBehaviorType.AfterSilence,
                            duration: 550
                        }
                    });

                    const decoder = new prism.opus.Decoder({ rate: 48000, channels: 1, frameSize: 960 });
                    const chunks = [];

                    opusStream.pipe(decoder);
                    decoder.on('data', (c) => chunks.push(c));

                    decoder.on('end', async () => {
                        activeStreams.delete(userId);
                        if (chunks.length === 0) return;
                        const pcm = Buffer.concat(chunks);
                        console.log(`🎙️ [VOZ DETECTADA] Paquete PCM recibido de usuario ${userId}: ${pcm.length} bytes`);

                        // Mínimo 16000 bytes (~0.35s) para descartar clicks/tos/respiraciones
                        if (pcm.length > 16000) {
                            const wav = pcmToWavBuffer(pcm, 48000, 1);
                            const userSaid = await transcribeAudioBufferWithHF(wav);

                            if (userSaid && userSaid.trim().length > 3) {
                                const cleanSaid = userSaid.trim();
                                console.log(`🗣️ [VOZ TRANSCRITA] "${cleanSaid}"`);
                                const lower = cleanSaid.toLowerCase().replace(/[.,/#!$%^&*;:{}=\-_`~()?"']/g, '').trim();

                                // Descartar alucinaciones de Whisper comunes producidas por ruido/silencio
                                const noisePhrases = [
                                    'you', 'thank you', 'bye', 'bye bye', 'yeah', 'yes', 'no', 'subtitles by', 'amara.org',
                                    'silence', 'laughter', 'cough', 'music', 'unintelligible', 'thanks for watching',
                                    'subscribe', 'hola', 'goodbye', 'okay', 'ok'
                                ];
                                if (noisePhrases.includes(lower) || lower.length < 4) {
                                    return;
                                }

                                // Debe dirigirse estrictamente al Bot (ej: "Bot, explícame...", "Bot qué es...", "Oye Bot...", "Bot...")
                                // Si estás hablando con otra persona en la llamada sin decir "Bot", se descarta en silencio absoluto
                                const isStrictBotCall = /^(bot|oye bot|hola bot|mira bot|dime bot|escucha bot)\b/i.test(lower) || /\b(bot)\b/i.test(lower);
                                if (!isStrictBotCall) {
                                    // Silencio absoluto: no le están hablando al bot
                                    return;
                                }

                                // Obtener el nombre del usuario real que habló en la llamada
                                let speakerName = 'Usuario';
                                try {
                                    const member = await message.guild.members.fetch(userId).catch(() => null);
                                    if (member) speakerName = member.displayName || member.user.username;
                                } catch (e) { }

                                chatSession.isResponding = true;

                                // 1. DETECCIÓN DE COMANDOS DE MÚSICA POR VOZ (Parar / Play)
                                const isMusicStop = /\b(para|parar|para la musica|quita la musica|apaga la musica|silencio|stop|callate|mute|pausa|pausar|quita eso|ya|basta)\b/i.test(lower);
                                const isMusicPlay = !isMusicStop && /\b(pon|ponme|reproduce|reproducir|toca|musica de|cancion de|tema de|cancion|musica)\b/i.test(lower);

                                if (isMusicStop) {
                                    player.stop();
                                    const queue = activeMusicQueues.get(message.guild.id);
                                    if (queue) {
                                        queue.songs = [];
                                        queue.isPlaying = false;
                                        if (queue.lastNowPlayingMsg) {
                                            queue.lastNowPlayingMsg.delete().catch(() => { });
                                            queue.lastNowPlayingMsg = null;
                                        }
                                    }

                                    if (activeMusicStreams.has(message.guild.id)) {
                                        const prev = activeMusicStreams.get(message.guild.id);
                                        try { if (prev.ytdlp) prev.ytdlp.kill(); } catch (e) { }
                                        try { if (prev.ffmpeg) prev.ffmpeg.kill(); } catch (e) { }
                                        activeMusicStreams.delete(message.guild.id);
                                    }
                                    const confirmText = '¡Oído cocina! Paro la música ahora mismo crack.';
                                    console.log(`🤖 [VOZ IA RESPUESTA] "${confirmText}"`);
                                    await playTtsResponseInVoice(confirmText, connection, player);
                                    chatSession.isResponding = false;
                                    return;
                                }

                                if (isMusicPlay) {
                                    let songQuery = cleanSaid
                                        .replace(/^(bot|oye bot|hola bot|mira bot|dime bot|escucha bot)[\s,:]*/i, '')
                                        .replace(/^(ponme|pon|reproduce|reproducir|toca|cancion|musica de|cancion de|tema de|en youtube)[\s,:]*/i, '')
                                        .replace(/\b(en youtube|por favor|porfa|crack)\b/ig, '')
                                        .trim();

                                    if (songQuery.length > 2) {
                                        const confirmText = `¡Marchando! Te busco y pongo "${songQuery}" en un momento.`;
                                        console.log(`🤖 [VOZ IA RESPUESTA] "${confirmText}"`);
                                        await playTtsResponseInVoice(confirmText, connection, player);

                                        let cleanTarget = songQuery.trim();
                                        if (cleanTarget.startsWith('http://') || cleanTarget.startsWith('https://')) {
                                            if (cleanTarget.includes('youtube.com/watch') || cleanTarget.includes('youtu.be/')) {
                                                cleanTarget = cleanTarget.split('&')[0];
                                            }
                                        }

                                        const queue = getMusicQueue(message.guild.id);
                                        queue.textChannel = message.channel;
                                        queue.connection = connection;
                                        queue.player = player;

                                        const songItem = {
                                            query: songQuery,
                                            cleanTarget,
                                            requester: speakerName ? `🎙️ **${speakerName}** (Voz)` : `<@${userId}>`,
                                            title: null,
                                            meta: null
                                        };

                                        if (queue.isPlaying) {
                                            const meta = await fetchYouTubeMetadata(cleanTarget);
                                            songItem.meta = meta;
                                            songItem.title = meta.title;
                                            queue.songs.push(songItem);

                                            // Actualizar el contenedor en reproducción con el nuevo conteo de canciones restantes
                                            await updateNowPlayingEmbed(message.guild.id);

                                            const logoPath = getLogoPath();
                                            const files = [];
                                            if (fs.existsSync(logoPath)) files.push(new AttachmentBuilder(logoPath, { name: 'logo.png' }));

                                            const queueAddEmbed = new EmbedBuilder()
                                                .setColor(0x3498DB)
                                                .setAuthor({
                                                    name: 'COLA DE MÚSICA • VALLECAS RP',
                                                    iconURL: fs.existsSync(logoPath) ? 'attachment://logo.png' : client.user.displayAvatarURL()
                                                })
                                                .setTitle(`📥 Añadida a la Cola (Posición #${queue.songs.length})`)
                                                .setDescription(`🎶 **Título:** \`${meta.title}\`\n⏱️ **Duración:** \`${meta.duration}\`\n👤 **Pedida por:** ${songItem.requester}`)
                                                .setTimestamp();
                                            if (meta.thumbnail) queueAddEmbed.setThumbnail(meta.thumbnail);

                                            if (queue.textChannel) {
                                                queue.textChannel.send({ embeds: [queueAddEmbed], files })
                                                    .then(m => setTimeout(() => m.delete().catch(() => { }), 4000))
                                                    .catch(() => { });
                                            }
                                        } else {
                                            queue.songs = [songItem];
                                            await playNextInQueue(message.guild.id);
                                        }

                                        chatSession.isResponding = false;
                                        return;
                                    }
                                }

                                // 2. CONVERSACIÓN GENERAL / ROLEPLAY POR VOZ
                                const aiReply = await generateAiVoiceChatResponse(cleanSaid, chatSession.history);
                                console.log(`🤖 [VOZ IA RESPUESTA] "${aiReply}"`);

                                chatSession.history.push({ role: 'user', content: cleanSaid });
                                chatSession.history.push({ role: 'assistant', content: aiReply });
                                if (chatSession.history.length > 8) chatSession.history = chatSession.history.slice(-8);

                                try {
                                    await playTtsResponseInVoice(aiReply, connection, player);
                                } finally {
                                    chatSession.isResponding = false;
                                }
                            }
                        }
                    });

                    decoder.on('error', () => activeStreams.delete(userId));
                    opusStream.on('error', () => activeStreams.delete(userId));
                };

                receiver.speaking.on('start', handleVoiceChat);

                const logoPath = getLogoPath();
                const files = [];
                if (fs.existsSync(logoPath)) files.push(new AttachmentBuilder(logoPath, { name: 'logo.png' }));

                const chatEmbed = new EmbedBuilder()
                    .setColor(0xD900FF)
                    .setAuthor({
                        name: 'PROFESOR DE NORMATIVAS Y ASISTENTE IA • VALLECAS RP',
                        iconURL: fs.existsSync(logoPath) ? 'attachment://logo.png' : client.user.displayAvatarURL()
                    })
                    .setTitle('🎙️ Asistente de Voz y Normativas Activado')
                    .setDescription(
                        `👤 **Iniciado por:** <@${message.author.id}>\n` +
                        `🔊 **Canal de Voz:** <#${voiceChannel.id}>\n\n` +
                        `📚 **¿Cómo preguntarle las normativas?**\n` +
                        `Habla por el micrófono y dile:\n` +
                        `> 🗣️ *"Bot, explícame qué es VDM..."*\n` +
                        `> 🗣️ *"Bot, explícame el PKT..."*\n` +
                        `> 🗣️ *"Bot, explícame qué es valorar vida..."*\n` +
                        `> 🗣️ *"Bot, explícame el CK, PG o Fairplay..."*\n\n` +
                        `🎧 **El bot te responderá al instante con voz humana 100% gratuita y sin límites.**\n\n` +
                        `🛑 **Para desconectarlo:** Escribe **\`!callar\`** o **\`!salir-voz\`**.`
                    )
                    .setFooter({ text: 'VALLECAS RP • Voz Neuronal Microsoft de Alta Definición' })
                    .setTimestamp();

                return message.reply({ embeds: [chatEmbed], files });
            } catch (err) {
                console.error('Error al iniciar conversación de voz:', err);
                activeVoiceChats.delete(message.guild.id);
                return message.reply({ content: `❌ Error al conectar al canal de voz: ${err.message}` });
            }
        }

        // ----------------------------------------------------
        // ----------------------------------------------------
        // COMANDOS DE MÚSICA DE TEXTO: !play, !stop, !skip, !queue
        // ----------------------------------------------------
        if (['!play', '!p', '!reproducir'].includes(command)) {
            console.log(`\n🎵 [COMANDO MÚSICA !play] Ejecutado por ${message.author.tag} (${message.author.id}) en #${message.channel.name}`);
            console.log(`📥 [INPUT CANCIÓN]: "${args.slice(1).join(' ')}"`);

            // 1. Eliminar el mensaje del usuario inmediatamente y reintentar por si Discord estaba resolviendo el preview
            message.delete().then(() => {
                console.log(`🗑️ [BORRADO EXITOSO] Mensaje de !play del usuario eliminado.`);
            }).catch((err) => {
                console.log(`⚠️ [BORRADO PENDIENTE/ERROR]: ${err.message}`);
            });
            setTimeout(() => message.delete().catch(() => { }), 800);

            // 2. Barrer y limpiar cualquier comando !play / !stop / !skip previo que haya quedado arriba
            try {
                message.channel.messages.fetch({ limit: 10 }).then(recentMsgs => {
                    if (recentMsgs) {
                        for (const [, rMsg] of recentMsgs) {
                            if (!rMsg.author.bot && (
                                rMsg.content.trim().startsWith('!play') ||
                                rMsg.content.trim().startsWith('!p ') ||
                                rMsg.content.trim().startsWith('!reproducir') ||
                                rMsg.content.trim().startsWith('!stop') ||
                                rMsg.content.trim().startsWith('!parar') ||
                                rMsg.content.trim().startsWith('!skip')
                            )) {
                                rMsg.delete().then(() => console.log(`🧹 [BARRIDO] Comando anterior eliminado: "${rMsg.content}"`)).catch(() => { });
                            }
                        }
                    }
                }).catch((err) => console.log('⚠️ [ERROR BARRIDO]:', err.message));
            } catch (e) { }

            const logoPath = getLogoPath();
            const files = [];
            if (fs.existsSync(logoPath)) files.push(new AttachmentBuilder(logoPath, { name: 'logo.png' }));

            const voiceChannel = message.member?.voice?.channel;
            if (!voiceChannel) {
                const noVoiceEmbed = new EmbedBuilder()
                    .setColor(0xE74C3C)
                    .setAuthor({
                        name: 'REPRODUCTOR DE MÚSICA • VALLECAS RP',
                        iconURL: fs.existsSync(logoPath) ? 'attachment://logo.png' : client.user.displayAvatarURL()
                    })
                    .setDescription(`❌ <@${message.author.id}>, **debes estar conectado a un canal de voz** para reproducir música.`);

                return message.channel.send({ embeds: [noVoiceEmbed], files })
                    .then(m => setTimeout(() => m.delete().catch(() => { }), 3500))
                    .catch(() => { });
            }

            const query = args.slice(1).join(' ').trim();
            if (!query) {
                const noQueryEmbed = new EmbedBuilder()
                    .setColor(0x3498DB)
                    .setAuthor({
                        name: 'REPRODUCTOR DE MÚSICA • VALLECAS RP',
                        iconURL: fs.existsSync(logoPath) ? 'attachment://logo.png' : client.user.displayAvatarURL()
                    })
                    .setTitle('🎵 Uso del Comando de Música')
                    .setDescription('📌 **Uso:** `!play <canción o enlace de YouTube>`\n*Ejemplo:* `!play JC Reyes Messi`');

                return message.channel.send({ embeds: [noQueryEmbed], files })
                    .then(m => setTimeout(() => m.delete().catch(() => { }), 5000))
                    .catch(() => { });
            }

            let connection = getVoiceConnection(message.guild.id);
            let player;

            const chatSession = activeVoiceChats.get(message.guild.id);
            if (chatSession) {
                connection = chatSession.connection;
                player = chatSession.player;
            }

            if (!connection) {
                try {
                    connection = joinVoiceChannel({
                        channelId: voiceChannel.id,
                        guildId: voiceChannel.guild.id,
                        adapterCreator: voiceChannel.guild.voiceAdapterCreator,
                        selfDeaf: false,
                        selfMute: false
                    });
                    player = createAudioPlayer();
                    connection.subscribe(player);

                    activeVoiceChats.set(message.guild.id, {
                        userId: message.author.id,
                        userName: message.author.username,
                        channelId: message.channel.id,
                        connection,
                        player,
                        isResponding: false,
                        lastInteraction: 0,
                        history: []
                    });
                } catch (e) {
                    const connErr = new EmbedBuilder()
                        .setColor(0xE74C3C)
                        .setDescription(`❌ Error al conectar al canal de voz: ${e.message}`);
                    return message.channel.send({ embeds: [connErr] }).then(m => setTimeout(() => m.delete().catch(() => { }), 3000)).catch(() => { });
                }
            } else if (!player) {
                player = createAudioPlayer();
                connection.subscribe(player);
            }

            const queue = getMusicQueue(message.guild.id);
            queue.textChannel = message.channel;
            queue.connection = connection;
            queue.player = player;

            // Manejar evento de finalización para avanzar en la cola
            player.removeAllListeners(AudioPlayerStatus.Idle);
            player.on(AudioPlayerStatus.Idle, () => {
                if (queue.isManualSkip) {
                    queue.isManualSkip = false;
                    console.log(`ℹ️ [IDLE CONTROLADO] Salto manual gestionado por comando.`);
                    return;
                }

                console.log(`🎵 [CANCIÓN TERMINADA] Avanzando cola de forma natural...`);
                if (queue.songs.length > 0) {
                    queue.songs.shift(); // Eliminar la que acaba de terminar
                    if (queue.songs.length > 0) {
                        playNextInQueue(message.guild.id);
                    } else {
                        queue.isPlaying = false;
                        if (queue.lastNowPlayingMsg) {
                            queue.lastNowPlayingMsg.delete().catch(() => { });
                            queue.lastNowPlayingMsg = null;
                        }
                    }
                }
            });

            // Limpiar URL si viene de YouTube
            let cleanTarget = query.trim();
            if (cleanTarget.startsWith('http://') || cleanTarget.startsWith('https://')) {
                if (cleanTarget.includes('youtube.com/watch') || cleanTarget.includes('youtu.be/')) {
                    cleanTarget = cleanTarget.split('&')[0];
                }
            }

            const songItem = {
                query,
                cleanTarget,
                requester: `<@${message.author.id}>`,
                title: null,
                meta: null
            };

            if (queue.isPlaying) {
                // Obtener metadatos para la cola
                const meta = await fetchYouTubeMetadata(cleanTarget);
                songItem.meta = meta;
                songItem.title = meta.title;
                queue.songs.push(songItem);

                // Actualizar el contenedor en reproducción con el nuevo conteo de canciones restantes
                await updateNowPlayingEmbed(message.guild.id);

                const queueAddEmbed = new EmbedBuilder()
                    .setColor(0x3498DB) // Azul cola
                    .setAuthor({
                        name: 'COLA DE MÚSICA • VALLECAS RP',
                        iconURL: fs.existsSync(logoPath) ? 'attachment://logo.png' : client.user.displayAvatarURL()
                    })
                    .setTitle(`📥 Añadida a la Cola (Posición #${queue.songs.length})`)
                    .setDescription(`🎶 **Título:** \`${meta.title}\`\n⏱️ **Duración:** \`${meta.duration}\`\n👤 **Pedida por:** <@${message.author.id}>`)
                    .setTimestamp();

                if (meta.thumbnail) queueAddEmbed.setThumbnail(meta.thumbnail);

                const sentAdd = await message.channel.send({ embeds: [queueAddEmbed], files }).catch(() => null);
                if (sentAdd) {
                    setTimeout(() => sentAdd.delete().catch(() => { }), 4000);
                }
                return;
            } else {
                queue.songs = [songItem];
                const searchEmbed = new EmbedBuilder()
                    .setColor(0xF1C40F) // Amarillo Buscando
                    .setAuthor({
                        name: 'REPRODUCTOR DE MÚSICA • VALLECAS RP',
                        iconURL: fs.existsSync(logoPath) ? 'attachment://logo.png' : client.user.displayAvatarURL()
                    })
                    .setDescription(`🔎 **Buscando y preparando canción:** \`${cleanTarget.substring(0, 70)}\`...`);

                const searchMsg = await message.channel.send({ embeds: [searchEmbed], files }).catch(() => null);
                if (searchMsg) {
                    setTimeout(() => searchMsg.delete().catch(() => { }), 3000);
                }

                await playNextInQueue(message.guild.id);
                return;
            }
        }

        // COMANDO: !stop (Detiene la música y limpia la cola)
        if (['!stop', '!parar', '!detener'].includes(command)) {
            console.log(`\n⏹️ [COMANDO !stop] Ejecutado por ${message.author.tag} en #${message.channel.name}`);
            message.delete().then(() => console.log('🗑️ [BORRADO EXITOSO] Mensaje de !stop eliminado.')).catch(() => { });
            setTimeout(() => message.delete().catch(() => { }), 800);

            const queue = activeMusicQueues.get(message.guild.id);
            if (queue) {
                queue.isManualSkip = true;
                queue.songs = [];
                queue.isPlaying = false;
                if (queue.player) queue.player.stop();
                if (queue.lastNowPlayingMsg) {
                    queue.lastNowPlayingMsg.delete().catch(() => { });
                    queue.lastNowPlayingMsg = null;
                }
            }

            if (activeMusicStreams.has(message.guild.id)) {
                const prev = activeMusicStreams.get(message.guild.id);
                try { if (prev.ytdlp) prev.ytdlp.kill(); } catch (e) { }
                try { if (prev.ffmpeg) prev.ffmpeg.kill(); } catch (e) { }
                activeMusicStreams.delete(message.guild.id);
            }

            const chatSession = activeVoiceChats.get(message.guild.id);
            if (chatSession && chatSession.player) {
                chatSession.player.stop();
            }

            const logoPath = getLogoPath();
            const files = [];
            if (fs.existsSync(logoPath)) files.push(new AttachmentBuilder(logoPath, { name: 'logo.png' }));

            const stopEmbed = new EmbedBuilder()
                .setColor(0xE74C3C) // Rojo stop
                .setAuthor({
                    name: 'REPRODUCTOR DE MÚSICA • VALLECAS RP',
                    iconURL: fs.existsSync(logoPath) ? 'attachment://logo.png' : client.user.displayAvatarURL()
                })
                .setDescription('⏹️ **Música detenida y cola de reproducción vaciada.**');

            const stopMsg = await message.channel.send({ embeds: [stopEmbed], files }).catch(() => null);
            if (stopMsg) {
                setTimeout(() => stopMsg.delete().catch(() => { }), 3000);
            }
            console.log('✅ [MÚSICA DETENIDA] Audio parado y cola vaciada.');
            return;
        }

        // COMANDO: !skip / !next (Salta a la siguiente canción)
        if (['!skip', '!next', '!saltar', '!siguiente'].includes(command)) {
            console.log(`\n⏭️ [COMANDO !skip] Ejecutado por ${message.author.tag} en #${message.channel.name}`);
            message.delete().then(() => console.log('🗑️ [BORRADO EXITOSO] Mensaje de !skip eliminado.')).catch(() => { });
            setTimeout(() => message.delete().catch(() => { }), 800);

            const logoPath = getLogoPath();
            const files = [];
            if (fs.existsSync(logoPath)) files.push(new AttachmentBuilder(logoPath, { name: 'logo.png' }));

            const queue = activeMusicQueues.get(message.guild.id);
            if (!queue || queue.songs.length === 0 || !queue.isPlaying) {
                const noPlayEmbed = new EmbedBuilder()
                    .setColor(0xE74C3C)
                    .setAuthor({
                        name: 'REPRODUCTOR DE MÚSICA • VALLECAS RP',
                        iconURL: fs.existsSync(logoPath) ? 'attachment://logo.png' : client.user.displayAvatarURL()
                    })
                    .setDescription('❌ **No hay ninguna canción reproduciéndose actualmente.**');

                return message.channel.send({ embeds: [noPlayEmbed], files })
                    .then(m => setTimeout(() => m.delete().catch(() => { }), 3000))
                    .catch(() => { });
            }

            queue.isManualSkip = true;
            const skippedSong = queue.songs.shift(); // Quitar la que estaba sonando
            console.log(`⏭️ [CANCIÓN SALTADA]: "${skippedSong.title || skippedSong.query}" | Restantes en cola: ${queue.songs.length}`);

            if (activeMusicStreams.has(message.guild.id)) {
                const prev = activeMusicStreams.get(message.guild.id);
                try { if (prev.ytdlp) prev.ytdlp.kill(); } catch (e) { }
                try { if (prev.ffmpeg) prev.ffmpeg.kill(); } catch (e) { }
                activeMusicStreams.delete(message.guild.id);
            }
            if (queue.player) queue.player.stop();

            if (queue.songs.length > 0) {
                const skipEmbed = new EmbedBuilder()
                    .setColor(0x2ECC71) // Verde skip
                    .setAuthor({
                        name: 'REPRODUCTOR DE MÚSICA • VALLECAS RP',
                        iconURL: fs.existsSync(logoPath) ? 'attachment://logo.png' : client.user.displayAvatarURL()
                    })
                    .setDescription(`⏭️ **Canción saltada:** \`${skippedSong.title || skippedSong.query}\`\n▶️ *Cargando siguiente tema (${queue.songs.length} restantes)...*`);

                const sentSkip = await message.channel.send({ embeds: [skipEmbed], files }).catch(() => null);
                if (sentSkip) {
                    setTimeout(() => sentSkip.delete().catch(() => { }), 3000);
                }
                await playNextInQueue(message.guild.id);
            } else {
                queue.isPlaying = false;
                if (queue.lastNowPlayingMsg) {
                    queue.lastNowPlayingMsg.delete().catch(() => { });
                    queue.lastNowPlayingMsg = null;
                }

                const skipEndEmbed = new EmbedBuilder()
                    .setColor(0x95A5A6) // Gris
                    .setAuthor({
                        name: 'REPRODUCTOR DE MÚSICA • VALLECAS RP',
                        iconURL: fs.existsSync(logoPath) ? 'attachment://logo.png' : client.user.displayAvatarURL()
                    })
                    .setDescription(`⏭️ **Canción saltada:** \`${skippedSong.title || skippedSong.query}\`\n⏹️ *No quedan más canciones en la cola.*`);

                const sentSkipEnd = await message.channel.send({ embeds: [skipEndEmbed], files }).catch(() => null);
                if (sentSkipEnd) {
                    setTimeout(() => sentSkipEnd.delete().catch(() => { }), 3000);
                }
            }
            return;
        }

        // COMANDO: !queue / !cola (Muestra las canciones en espera)
        if (['!queue', '!cola', '!playlist'].includes(command)) {
            await message.delete().catch(() => { });

            const logoPath = getLogoPath();
            const files = [];
            if (fs.existsSync(logoPath)) files.push(new AttachmentBuilder(logoPath, { name: 'logo.png' }));

            const queue = activeMusicQueues.get(message.guild.id);
            if (!queue || queue.songs.length === 0) {
                const emptyEmbed = new EmbedBuilder()
                    .setColor(0x95A5A6)
                    .setAuthor({
                        name: 'COLA DE MÚSICA • VALLECAS RP',
                        iconURL: fs.existsSync(logoPath) ? 'attachment://logo.png' : client.user.displayAvatarURL()
                    })
                    .setDescription('📭 **La cola de música está vacía.** Usa `!play <canción>` para añadir temas.');

                return message.channel.send({ embeds: [emptyEmbed], files })
                    .then(m => setTimeout(() => m.delete().catch(() => { }), 4000))
                    .catch(() => { });
            }

            let queueDesc = '';
            queue.songs.slice(0, 10).forEach((s, idx) => {
                const songTitle = s.meta ? s.meta.title : (s.title || s.query);
                const songDuration = s.meta ? `\`(${s.meta.duration})\`` : '';
                queueDesc += `${idx === 0 ? '▶️ **[Sonando Ahora]**' : `\`#${idx + 1}\``} **${songTitle}** ${songDuration}\n> Pedida por: ${s.requester}\n\n`;
            });

            if (queue.songs.length > 10) {
                queueDesc += `*... y ${queue.songs.length - 10} canciones más en espera.*`;
            }

            const queueEmbed = new EmbedBuilder()
                .setColor(0xD900FF) // Violeta
                .setAuthor({
                    name: 'COLA DE REPRODUCCIÓN • VALLECAS RP',
                    iconURL: fs.existsSync(logoPath) ? 'attachment://logo.png' : client.user.displayAvatarURL()
                })
                .setTitle(`🎶 Lista de Espera (${queue.songs.length} temas)`)
                .setDescription(queueDesc)
                .setFooter({ text: 'Usa !skip para saltar al siguiente tema' })
                .setTimestamp();

            const sentQueue = await message.channel.send({ embeds: [queueEmbed], files }).catch(() => null);
            if (sentQueue) {
                setTimeout(() => sentQueue.delete().catch(() => { }), 12000);
            }
            return;
        }

        // COMANDO: !callar / !salir-voz (Desconecta al bot de voz)
        if (['!cancelar-entrevista', '!salir-voz', '!kick-voz', '!callar', '!desconectar-voz', '!leave'].includes(command)) {
            await message.delete().catch(() => { });

            const logoPath = getLogoPath();
            const files = [];
            if (fs.existsSync(logoPath)) files.push(new AttachmentBuilder(logoPath, { name: 'logo.png' }));

            const queue = activeMusicQueues.get(message.guild.id);
            if (queue) {
                queue.songs = [];
                queue.isPlaying = false;
                if (queue.player) queue.player.stop();
                if (queue.lastNowPlayingMsg) {
                    queue.lastNowPlayingMsg.delete().catch(() => { });
                    queue.lastNowPlayingMsg = null;
                }
                activeMusicQueues.delete(message.guild.id);
            }

            if (activeMusicStreams.has(message.guild.id)) {
                const prev = activeMusicStreams.get(message.guild.id);
                try { if (prev.ytdlp) prev.ytdlp.kill(); } catch (e) { }
                try { if (prev.ffmpeg) prev.ffmpeg.kill(); } catch (e) { }
                activeMusicStreams.delete(message.guild.id);
            }

            const chatSession = activeVoiceChats.get(message.guild.id);
            if (chatSession) {
                try { if (chatSession.connection) chatSession.connection.destroy(); } catch (e) { }
                activeVoiceChats.delete(message.guild.id);

                const leaveEmbed = new EmbedBuilder()
                    .setColor(0xE74C3C)
                    .setAuthor({
                        name: 'SISTEMA DE VOZ • VALLECAS RP',
                        iconURL: fs.existsSync(logoPath) ? 'attachment://logo.png' : client.user.displayAvatarURL()
                    })
                    .setDescription('👋 **Sesión de voz y música finalizada. Bot desconectado.**');

                return message.channel.send({ embeds: [leaveEmbed], files }).then(m => setTimeout(() => m.delete().catch(() => { }), 3000)).catch(() => { });
            }

            const session = activeVoiceInterviews.get(message.guild.id);
            if (session) {
                try { if (session.connection) session.connection.destroy(); } catch (e) { }
                activeVoiceInterviews.delete(message.guild.id);

                const interviewCancelEmbed = new EmbedBuilder()
                    .setColor(0xE74C3C)
                    .setAuthor({
                        name: 'SISTEMA DE VOZ • VALLECAS RP',
                        iconURL: fs.existsSync(logoPath) ? 'attachment://logo.png' : client.user.displayAvatarURL()
                    })
                    .setDescription('🛑 **Entrevista de voz cancelada y bot desconectado del canal.**');

                return message.channel.send({ embeds: [interviewCancelEmbed], files }).then(m => setTimeout(() => m.delete().catch(() => { }), 3000)).catch(() => { });
            } else {
                const connection = getVoiceConnection(message.guild.id);
                if (connection) {
                    connection.destroy();
                    const discEmbed = new EmbedBuilder()
                        .setColor(0xE74C3C)
                        .setAuthor({
                            name: 'SISTEMA DE VOZ • VALLECAS RP',
                            iconURL: fs.existsSync(logoPath) ? 'attachment://logo.png' : client.user.displayAvatarURL()
                        })
                        .setDescription('👋 **Bot desconectado del canal de voz.**');

                    return message.channel.send({ embeds: [discEmbed], files }).then(m => setTimeout(() => m.delete().catch(() => { }), 3000)).catch(() => { });
                }

                const notConnEmbed = new EmbedBuilder()
                    .setColor(0x95A5A6)
                    .setDescription('ℹ️ El bot no está conectado a ningún canal de voz.');
                return message.channel.send({ embeds: [notConnEmbed] }).then(m => setTimeout(() => m.delete().catch(() => { }), 3000)).catch(() => { });
            }
        }

        // COMANDO: !notificarstream / !panelstream (Publica el Panel de Directos Oficial)
        if (['!notificarstream', '!panelstream', '!paneldirectos', '!streampanel'].includes(command)) {
            await message.delete().catch(() => { });
            const hasStaff = await isStaffMember(message.member, message.guild, message.author.id);
            if (!hasStaff) {
                const noPermsMsg = await message.channel.send('❌ Solo los miembros de **Staff** o el **Creador** pueden usar este comando.').catch(() => null);
                if (noPermsMsg) setTimeout(() => noPermsMsg.delete().catch(() => { }), 4000);
                return;
            }

            const gId = message.guild?.id;
            const embed = buildStreamPanelEmbed(gId);
            const row = buildStreamPanelRow();
            const files = guildManager.resolveGuildVisuals(gId, 'directos').files;

            await message.channel.send({
                embeds: [embed],
                components: [row],
                files
            });
            console.log(`🟣 [PANEL DIRECTOS] Panel enviado por ${message.author.tag} en #${message.channel.name}`);
            return;
        }

        // ==========================================
        // COMANDOS DE STREAMERS: !addtwitch / !addtiktok / !addstreamer
        // ==========================================
        if (['!addtwitch', '!agregartwitch', '!nuevotwitch', '!settwitch'].includes(command)) {
            await message.delete().catch(() => { });
            if (!isBotOwner(message.author.id)) {
                return sendDeniedAccessMessage(message);
            }

            const targetUser = message.mentions.users.first();
            // Filtrar y buscar la URL o nombre de usuario
            const cleanArgs = args.filter(a => !a.startsWith('<@') && a !== command && !a.startsWith('!'));
            const urlArg = cleanArgs.find(a => a.startsWith('http') || a.includes('twitch.tv') || a.includes('.tv/')) || cleanArgs[0];

            if (!targetUser || !urlArg) {
                const helpMsg = await message.channel.send({
                    content: '🟣 **Uso correcto:** `!addtwitch @usuario <enlace_o_usuario_twitch> [título opcional]`\n*Ejemplo:* `!addtwitch @Alvin https://twitch.tv/alvin_0803`'
                }).catch(() => null);
                if (helpMsg) setTimeout(() => helpMsg.delete().catch(() => { }), 6000);
                return;
            }

            let fullUrl = urlArg.startsWith('http') ? urlArg : `https://twitch.tv/${urlArg.replace(/^@/, '')}`;
            const customTitle = cleanArgs.filter(a => a !== urlArg).join(' ').trim();

            const gIdTw = message.guild?.id;
            const gNameTw = guildManager.resolveGuildVisuals(gIdTw).name;
            saveStreamer(targetUser.id, {
                twitchUrl: fullUrl,
                twitchTitle: customTitle || null,
                name: targetUser.username
            }, gIdTw);

            const successEmbed = new EmbedBuilder()
                .setColor(0x9146FF) // Morado Twitch
                .setAuthor({
                    name: `SISTEMA DE STREAMERS | TWITCH • ${gNameTw} 🇪🇸`,
                    iconURL: client.user.displayAvatarURL()
                })
                .setTitle('🟣 ¡Canal de Twitch Registrado con Éxito!')
                .setThumbnail(targetUser.displayAvatarURL({ dynamic: true }))
                .setDescription(
                    `✨ Se ha configurado el canal oficial de **Twitch** para el streamer.\n\n` +
                    `👤 **Streamer:** <@${targetUser.id}>\n` +
                    `📺 **Plataforma:** \`Twitch\`\n` +
                    `🔗 **Canal:** [${fullUrl}](${fullUrl})\n` +
                    (customTitle ? `🏷️ **Título por defecto:** *"${customTitle}"*\n` : '') +
                    `\n> 💡 *Al pulsar **"Notificar Twitch"** en el panel se publicará este canal.*`
                )
                .setFooter({ text: `${gNameTw} • Creadores de Contenido Oficiales` })
                .setTimestamp();

            const successMsg = await message.channel.send({ embeds: [successEmbed] }).catch(() => null);
            if (successMsg) setTimeout(() => successMsg.delete().catch(() => { }), 10000);
            return;
        }

        if (['!addtiktok', '!agregartiktok', '!nuevotiktok', '!settiktok'].includes(command)) {
            await message.delete().catch(() => { });
            if (!isBotOwner(message.author.id)) {
                return sendDeniedAccessMessage(message);
            }

            const targetUser = message.mentions.users.first();
            const cleanArgs = args.filter(a => !a.startsWith('<@') && a !== command && !a.startsWith('!'));
            const urlArg = cleanArgs.find(a => a.startsWith('http') || a.includes('tiktok.com') || a.includes('.com/@')) || cleanArgs[0];

            if (!targetUser || !urlArg) {
                const helpMsg = await message.channel.send({
                    content: '🌸 **Uso correcto:** `!addtiktok @usuario <enlace_o_usuario_tiktok> [título opcional]`\n*Ejemplo:* `!addtiktok @Alvin https://www.tiktok.com/@alvin_armys`'
                }).catch(() => null);
                if (helpMsg) setTimeout(() => helpMsg.delete().catch(() => { }), 6000);
                return;
            }

            let fullUrl = urlArg.startsWith('http') ? urlArg : `https://www.tiktok.com/@${urlArg.replace(/^@/, '')}`;
            const customTitle = cleanArgs.filter(a => a !== urlArg).join(' ').trim();

            const gIdTk = message.guild?.id;
            const gNameTk = guildManager.resolveGuildVisuals(gIdTk).name;
            saveStreamer(targetUser.id, {
                tiktokUrl: fullUrl,
                tiktokTitle: customTitle || null,
                name: targetUser.username
            }, gIdTk);

            const successEmbed = new EmbedBuilder()
                .setColor(0xFE2C55) // Rosa TikTok
                .setAuthor({
                    name: `SISTEMA DE STREAMERS | TIKTOK • ${gNameTk} 🇪🇸`,
                    iconURL: client.user.displayAvatarURL()
                })
                .setTitle('🌸 ¡Canal de TikTok Registrado con Éxito!')
                .setThumbnail(targetUser.displayAvatarURL({ dynamic: true }))
                .setDescription(
                    `✨ Se ha configurado el canal oficial de **TikTok LIVE** para el streamer.\n\n` +
                    `👤 **Streamer:** <@${targetUser.id}>\n` +
                    `📺 **Plataforma:** \`TikTok LIVE\`\n` +
                    `🔗 **Canal:** [${fullUrl}](${fullUrl})\n` +
                    (customTitle ? `🏷️ **Título por defecto:** *"${customTitle}"*\n` : '') +
                    `\n> 💡 *Al pulsar **"Notificar TikTok"** en el panel se publicará este canal.*`
                )
                .setFooter({ text: `${gNameTk} • Creadores de Contenido Oficiales` })
                .setTimestamp();

            const successMsg = await message.channel.send({ embeds: [successEmbed] }).catch(() => null);
            if (successMsg) setTimeout(() => successMsg.delete().catch(() => { }), 10000);
            return;
        }

        if (['!addkick', '!agregarkick', '!nuevokick', '!setkick'].includes(command)) {
            await message.delete().catch(() => { });
            if (!isBotOwner(message.author.id)) {
                return sendDeniedAccessMessage(message);
            }

            const targetUser = message.mentions.users.first();
            const cleanArgs = args.filter(a => !a.startsWith('<@') && a !== command && !a.startsWith('!'));
            const urlArg = cleanArgs.find(a => a.startsWith('http') || a.includes('kick.com') || a.includes('.com/')) || cleanArgs[0];

            if (!targetUser || !urlArg) {
                const helpMsg = await message.channel.send({
                    content: '🟢 **Uso correcto:** `!addkick @usuario <enlace_o_usuario_kick> [título opcional]`\n*Ejemplo:* `!addkick @Alvin https://kick.com/alvin_rp`'
                }).catch(() => null);
                if (helpMsg) setTimeout(() => helpMsg.delete().catch(() => { }), 6000);
                return;
            }

            let fullUrl = urlArg.startsWith('http') ? urlArg : `https://kick.com/${urlArg.replace(/^@/, '')}`;
            const customTitle = cleanArgs.filter(a => a !== urlArg).join(' ').trim();

            const gIdKk = message.guild?.id;
            const gNameKk = guildManager.resolveGuildVisuals(gIdKk).name;
            saveStreamer(targetUser.id, {
                kickUrl: fullUrl,
                kickTitle: customTitle || null,
                name: targetUser.username
            }, gIdKk);

            const successEmbed = new EmbedBuilder()
                .setColor(0x53FC18) // Verde Kick
                .setAuthor({
                    name: `SISTEMA DE STREAMERS | KICK • ${gNameKk} 🇪🇸`,
                    iconURL: client.user.displayAvatarURL()
                })
                .setTitle('🟢 ¡Canal de Kick Registrado con Éxito!')
                .setThumbnail(targetUser.displayAvatarURL({ dynamic: true }))
                .setDescription(
                    `✨ Se ha configurado el canal oficial de **Kick** para el streamer.\n\n` +
                    `👤 **Streamer:** <@${targetUser.id}>\n` +
                    `📺 **Plataforma:** \`Kick\`\n` +
                    `🔗 **Canal:** [${fullUrl}](${fullUrl})\n` +
                    (customTitle ? `🏷️ **Título por defecto:** *"${customTitle}"*\n` : '') +
                    `\n> 💡 *Al pulsar **"Notificar Kick"** en el panel se publicará este canal.*`
                )
                .setFooter({ text: `${gNameKk} • Creadores de Contenido Oficiales` })
                .setTimestamp();

            const successMsg = await message.channel.send({ embeds: [successEmbed] }).catch(() => null);
            if (successMsg) setTimeout(() => successMsg.delete().catch(() => { }), 10000);
            return;
        }

        // COMANDO GENERAL: !addstreamer @usuario <url_canal>
        if (['!addstreamer', '!agregarstreamer', '!nuevostreamer'].includes(command)) {
            await message.delete().catch(() => { });
            if (!isBotOwner(message.author.id)) {
                return sendDeniedAccessMessage(message);
            }

            const targetUser = message.mentions.users.first();
            const remainingArgs = args.filter(a => !a.startsWith('<@'));

            if (!targetUser || remainingArgs.length === 0) {
                const helpMsg = await message.channel.send({
                    content: '⚠️ **Uso:**\n• `!addtwitch @usuario <url_twitch>` (Para Twitch)\n• `!addkick @usuario <url_kick>` (Para Kick)\n• `!addtiktok @usuario <url_tiktok>` (Para TikTok)\n• `!addstreamer @usuario <url>` (Detecta automáticamente)'
                }).catch(() => null);
                if (helpMsg) setTimeout(() => helpMsg.delete().catch(() => { }), 6000);
                return;
            }

            const rawInput = remainingArgs[0];
            let fullUrl = rawInput.startsWith('http') ? rawInput : (rawInput.includes('tiktok') ? `https://www.tiktok.com/@${rawInput.replace(/^@/, '')}` : (rawInput.includes('kick') ? `https://kick.com/${rawInput.replace(/^@/, '')}` : `https://twitch.tv/${rawInput.replace(/^@/, '')}`));
            let isTikTok = fullUrl.includes('tiktok.com');
            let isKick = fullUrl.includes('kick.com');
            let isTwitch = fullUrl.includes('twitch.tv') || (!isTikTok && !isKick);
            let platform = isTikTok ? 'TikTok' : (isKick ? 'Kick' : 'Twitch');

            saveStreamer(targetUser.id, {
                tiktokUrl: isTikTok ? fullUrl : undefined,
                kickUrl: isKick ? fullUrl : undefined,
                twitchUrl: isTwitch ? fullUrl : undefined,
                name: targetUser.username
            }, message.guild?.id);

            const successMsg = await message.channel.send({
                content: `✅ **Streamer registrado:** <@${targetUser.id}> en \`${platform}\` -> <${fullUrl}>`
            }).catch(() => null);
            if (successMsg) setTimeout(() => successMsg.delete().catch(() => { }), 6000);
            return;
        }

        // COMANDO: !delstreamer @usuario [twitch/tiktok/todo] o !delstreamer ID
        if (['!delstreamer', '!eliminarstreamer', '!quitarstreamer'].includes(command)) {
            await message.delete().catch(() => { });
            if (!isBotOwner(message.author.id)) {
                return sendDeniedAccessMessage(message);
            }

            const rawIdArg = args.slice(1).find(a => !a.startsWith('!'));
            const targetUser = message.mentions.users.first();
            const targetId = targetUser ? targetUser.id : (rawIdArg ? rawIdArg.replace(/[<@!>]/g, '') : null);

            if (!targetId) {
                const helpMsg = await message.channel.send('⚠️ **Uso:** `!delstreamer @usuario` o `!delstreamer <ID_Usuario>`').catch(() => null);
                if (helpMsg) setTimeout(() => helpMsg.delete().catch(() => { }), 5000);
                return;
            }

            const removed = removeStreamer(targetId, message.guild?.id);
            const msg = removed
                ? `🗑️ Streamer \`${targetId}\` (<@${targetId}>) eliminado de la base de datos de directos.`
                : `⚠️ El usuario con ID \`${targetId}\` no estaba registrado.`;

            const resMsg = await message.channel.send(msg).catch(() => null);
            if (resMsg) setTimeout(() => resMsg.delete().catch(() => { }), 6000);
            return;
        }

        // COMANDO: !streamers (Lista de streamers registrados)
        if (['!streamers', '!listastreamers'].includes(command)) {
            await message.delete().catch(() => { });
            const streamers = getStreamersData(message.guild?.id);
            const keys = Object.keys(streamers);

            if (keys.length === 0) {
                const emptyMsg = await message.channel.send('ℹ️ No hay streamers registrados manualmente aún. Usa `!addtwitch`, `!addkick` o `!addtiktok`').catch(() => null);
                if (emptyMsg) setTimeout(() => emptyMsg.delete().catch(() => { }), 6000);
                return;
            }

            let desc = '';
            for (const uid of keys) {
                const st = streamers[uid] || {};
                let platformsText = [];
                if (st.twitchUrl) platformsText.push(`🟣 **Twitch:** [Ver Canal](${st.twitchUrl})`);
                if (st.kickUrl) platformsText.push(`🟢 **Kick:** [Ver Canal](${st.kickUrl})`);
                if (st.tiktokUrl) platformsText.push(`🌸 **TikTok:** [Ver LIVE](${st.tiktokUrl})`);
                if (st.url && !st.twitchUrl && !st.kickUrl && !st.tiktokUrl) {
                    if (st.url.includes('kick.com')) platformsText.push(`🟢 **Kick:** [Ver Canal](${st.url})`);
                    else if (st.url.includes('tiktok.com')) platformsText.push(`🌸 **TikTok:** [Ver LIVE](${st.url})`);
                    else if (st.url.includes('twitch.tv')) platformsText.push(`🟣 **Twitch:** [Ver Canal](${st.url})`);
                    else platformsText.push(`🔗 [${st.platform || 'Canal'}](${st.url})`);
                }
                if (platformsText.length === 0) {
                    platformsText.push(`🔗 *Canal configurado* (${st.name || 'Sin enlace directo'})`);
                }

                desc += `> 👤 <@${uid}>\n> ${platformsText.join('\n> ')}\n\n`;
            }

            const vLs = guildManager.resolveGuildVisuals(message.guild?.id);
            const listEmbed = new EmbedBuilder()
                .setColor(vLs.color)
                .setTitle(`🟣 Base de Datos de Creadores y Streamers (${vLs.name})`)
                .setDescription(desc)
                .setFooter({ text: `${vLs.name} • Usa !addtwitch, !addkick o !addtiktok` })
                .setTimestamp();

            const listMsg = await message.channel.send({ embeds: [listEmbed] }).catch(() => null);
            if (listMsg) setTimeout(() => listMsg.delete().catch(() => { }), 20000);
            return;
        }

        // COMANDO: !limpiarstreamers / !limiarstreamers (Elimina todos los streamers registrados en el bot)
        if (['!limpiarstreamers', '!limiarstreamers', '!clearstreamers', '!borrarstreamers', '!vaciarstreamers'].includes(command)) {
            await message.delete().catch(() => { });
            if (!isBotOwner(message.author.id)) {
                return sendDeniedAccessMessage(message);
            }

            const prevData = getStreamersData();
            const count = Object.keys(prevData).length;
            clearAllStreamers();

            const clearMsg = await message.channel.send({
                content: `🧹 **Lista de streamers vaciada con éxito:** Se han eliminado los **${count}** streamer(s) registrados en el bot.`
            }).catch(() => null);
            if (clearMsg) setTimeout(() => clearMsg.delete().catch(() => { }), 6000);
            console.log(`🧹 [STREAMERS] Lista de streamers vaciada por ${message.author.tag} (${count} eliminados).`);
            return;
        }

        // ====================================================
        // COMANDOS DE CONFIGURACIÓN DE CANAL PARA SANCIONES
        // ====================================================

        // 1. Configurar dónde se PUBLICAN los expedientes de sanciones oficiales
        if (['!setcanal-sanciones', '!setcanal-sancion', '!canalsanciones', '!fijar-sanciones'].includes(command) ||
            (['!setcanal', '!fijar-canal', '!canal'].includes(command) && ['sancion', 'sanciones', 'expedientes', 'logs-sanciones'].includes(args[1]?.toLowerCase()))) {
            await message.delete().catch(() => { });
            if (!isBotOwner(message.author.id)) {
                return sendDeniedAccessMessage(message);
            }

            // Extraer posible ID o mención de cualquier argumento
            const rawChannelId = args.slice(1).join(' ').match(/\d{17,20}/)?.[0];
            let targetChannel = message.mentions.channels.first();

            if (!targetChannel && rawChannelId) {
                targetChannel = message.guild.channels.cache.get(rawChannelId) ||
                    await client.channels.fetch(rawChannelId).catch(() => null);
            }
            if (!targetChannel) targetChannel = message.channel;

            await updateConfig('CHANNEL_SANCIONES_ID', targetChannel.id, message.guild?.id);

            const confEmbed = new EmbedBuilder()
                .setColor(0xE74C3C)
                .setTitle('🚨 Canal de Publicación de Sanciones Configurado')
                .setDescription(`✅ Los expedientes de sanciones y actas disciplinarias se publicarán ahora en: <#${targetChannel.id}> (\`${targetChannel.id}\`)`)
                .setFooter({ text: `${guildManager.resolveGuildVisuals(message.guild?.id).name} • Configuración Oficial de Moderación` })
                .setTimestamp();

            const confMsg = await message.channel.send({ embeds: [confEmbed] }).catch(() => null);
            if (confMsg) setTimeout(() => confMsg.delete().catch(() => { }), 8000);
            console.log(`🔧 [CONFIG] Canal de publicaciones de sanciones fijado en #${targetChannel.name || targetChannel.id} (${targetChannel.id}) por ${message.author.tag}`);
            return;
        }

        // 2. Configurar dónde se fija o envía el PANEL para que el Staff registre sanciones
        if (['!setcanal-panel-sanciones', '!setcanal-panelsanciones', '!canalpanelsanciones', '!fijar-panel-sanciones'].includes(command) ||
            (['!setcanal', '!fijar-canal', '!canal'].includes(command) && ['panel-sancion', 'panel-sanciones', 'panelsanciones', 'panelsancion', 'formulario-sanciones'].includes(args[1]?.toLowerCase()))) {
            await message.delete().catch(() => { });
            if (!isBotOwner(message.author.id)) {
                return sendDeniedAccessMessage(message);
            }

            const rawChannelId = args.slice(1).join(' ').match(/\d{17,20}/)?.[0];
            let targetChannel = message.mentions.channels.first();

            if (!targetChannel && rawChannelId) {
                targetChannel = message.guild.channels.cache.get(rawChannelId) ||
                    await client.channels.fetch(rawChannelId).catch(() => null);
            }
            if (!targetChannel) targetChannel = message.channel;

            await updateConfig('CHANNEL_SANCIONES_PANEL_ID', targetChannel.id, message.guild?.id);

            const confEmbed = new EmbedBuilder()
                .setColor(0xE74C3C)
                .setTitle('📋 Canal del Panel de Sanciones Configurado')
                .setDescription(`✅ El canal asignado para el Panel interactivo de Sanciones es: <#${targetChannel.id}> (\`${targetChannel.id}\`)\n\n💡 *Puedes enviar el panel allí escribiendo **\`!panel-sanciones\`**.*`)
                .setFooter({ text: `${guildManager.resolveGuildVisuals(message.guild?.id).name} • Configuración Oficial de Moderación` })
                .setTimestamp();

            const confMsg = await message.channel.send({ embeds: [confEmbed] }).catch(() => null);
            if (confMsg) setTimeout(() => confMsg.delete().catch(() => { }), 8000);
            console.log(`🔧 [CONFIG] Canal del panel de sanciones fijado en #${targetChannel.name || targetChannel.id} (${targetChannel.id}) por ${message.author.tag}`);
            return;
        }

        // 3. COMANDO: !panel-sanciones / !panelsanciones / !enviar-panel-sanciones (Envía el panel interactivo al canal actual o especificado)
        if (['!panel-sanciones', '!panelsanciones', '!enviar-panel-sanciones'].includes(command)) {
            await message.delete().catch(() => { });
            const hasStaff = await isStaffMember(message.member, message.guild, message.author.id);
            if (!hasStaff) return;

            const rawChannelId = args.slice(1).join(' ').match(/\d{17,20}/)?.[0];
            let targetChannel = message.mentions.channels.first();

            if (!targetChannel && rawChannelId) {
                targetChannel = message.guild.channels.cache.get(rawChannelId) ||
                    await client.channels.fetch(rawChannelId).catch(() => null);
            }

            if (!targetChannel) targetChannel = message.channel;

            const gId = message.guild?.id;
            const embed = buildSancionesPanelEmbed(gId);
            const row = buildSancionesPanelRow();
            const files = guildManager.resolveGuildVisuals(gId, 'sanciones').files;

            await targetChannel.send({
                embeds: [embed],
                components: [row],
                files
            }).catch(e => console.error('Error al enviar panel de sanciones:', e));

            console.log(`🚨 [PANEL SANCIONES] Panel interactivo de sanciones enviado con éxito a #${targetChannel.name} por ${message.author.tag}`);
            return;
        }

        // ====================================================
        // COMANDOS DE CONFIGURACIÓN DE CANAL PARA EVENTOS
        // ====================================================

        // 1. Configurar dónde se PUBLICAN los eventos oficiales (Canal 1 Principal)
        if (['!setcanal-eventos', '!setcanal-evento', '!canaleventos', '!fijar-eventos'].includes(command) ||
            (['!setcanal', '!fijar-canal', '!canal'].includes(command) && ['evento', 'eventos', 'anuncios-eventos', 'canal-eventos', 'eventos1', 'evento1'].includes(args[1]?.toLowerCase()))) {
            await message.delete().catch(() => { });
            if (!isBotOwner(message.author.id)) {
                return sendDeniedAccessMessage(message);
            }

            const rawChannelId = args.slice(1).join(' ').match(/\d{17,20}/)?.[0];
            let targetChannel = message.mentions.channels.first();

            if (!targetChannel && rawChannelId) {
                targetChannel = message.guild.channels.cache.get(rawChannelId) ||
                    await client.channels.fetch(rawChannelId).catch(() => null);
            }
            if (!targetChannel) targetChannel = message.channel;

            await updateConfig('CHANNEL_EVENTOS_ID', targetChannel.id, message.guild?.id);

            const confEmbed = new EmbedBuilder()
                .setColor(0xD900FF)
                .setTitle('🎉 Canal Principal de Eventos Configurado')
                .setDescription(`✅ Los anuncios oficiales de eventos se publicarán ahora en el **Canal 1**: <#${targetChannel.id}> (\`${targetChannel.id}\`)`)
                .setFooter({ text: `${guildManager.resolveGuildVisuals(message.guild?.id).name} • Configuración Oficial de Eventos` })
                .setTimestamp();

            const confMsg = await message.channel.send({ embeds: [confEmbed] }).catch(() => null);
            if (confMsg) setTimeout(() => confMsg.delete().catch(() => { }), 8000);
            console.log(`🔧 [CONFIG] Canal 1 de eventos fijado en #${targetChannel.name || targetChannel.id} (${targetChannel.id}) por ${message.author.tag}`);
            return;
        }

        // 1.2 Configurar el SEGUNDO CANAL donde se duplican los eventos oficiales (Canal 2 Secundario)
        if (['!setcanal-eventos2', '!setcanal-evento2', '!canaleventos2', '!fijar-eventos2'].includes(command) ||
            (['!setcanal', '!fijar-canal', '!canal'].includes(command) && ['evento2', 'eventos2', 'anuncios-eventos2', 'canal-eventos2', 'segundo-eventos'].includes(args[1]?.toLowerCase()))) {
            await message.delete().catch(() => { });
            if (!isBotOwner(message.author.id)) {
                return sendDeniedAccessMessage(message);
            }

            const rawChannelId = args.slice(1).join(' ').match(/\d{17,20}/)?.[0];
            let targetChannel = message.mentions.channels.first();

            if (!targetChannel && rawChannelId) {
                targetChannel = message.guild.channels.cache.get(rawChannelId) ||
                    await client.channels.fetch(rawChannelId).catch(() => null);
            }
            if (!targetChannel) targetChannel = message.channel;

            await updateConfig('CHANNEL_EVENTOS_2_ID', targetChannel.id, message.guild?.id);

            const confEmbed = new EmbedBuilder()
                .setColor(0xD900FF)
                .setTitle('🎉 Segundo Canal de Eventos Configurado (Dual-Channel)')
                .setDescription(`✅ Los anuncios de eventos se enviarán **también** al **Canal 2**: <#${targetChannel.id}> (\`${targetChannel.id}\`)\n\n*(Ahora cada evento se publicará a la vez en ambos canales).*`)
                .setFooter({ text: `${guildManager.resolveGuildVisuals(message.guild?.id).name} • Publicación Simultánea de Eventos` })
                .setTimestamp();

            const confMsg = await message.channel.send({ embeds: [confEmbed] }).catch(() => null);
            if (confMsg) setTimeout(() => confMsg.delete().catch(() => { }), 8000);
            console.log(`🔧 [CONFIG] Canal 2 de eventos fijado en #${targetChannel.name || targetChannel.id} (${targetChannel.id}) por ${message.author.tag}`);
            return;
        }

        // 2. Configurar dónde se fija o envía el PANEL para que el Staff publique eventos
        if (['!setcanal-panel-eventos', '!setcanal-paneleventos', '!canalpaneleventos', '!fijar-panel-eventos'].includes(command) ||
            (['!setcanal', '!fijar-canal', '!canal'].includes(command) && ['panel-evento', 'panel-eventos', 'paneleventos', 'panelevento', 'formulario-eventos'].includes(args[1]?.toLowerCase()))) {
            await message.delete().catch(() => { });
            if (!isBotOwner(message.author.id)) {
                return sendDeniedAccessMessage(message);
            }

            const rawChannelId = args.slice(1).join(' ').match(/\d{17,20}/)?.[0];
            let targetChannel = message.mentions.channels.first();

            if (!targetChannel && rawChannelId) {
                targetChannel = message.guild.channels.cache.get(rawChannelId) ||
                    await client.channels.fetch(rawChannelId).catch(() => null);
            }
            if (!targetChannel) targetChannel = message.channel;

            await updateConfig('CHANNEL_EVENTOS_PANEL_ID', targetChannel.id, message.guild?.id);

            const confEmbed = new EmbedBuilder()
                .setColor(0xD900FF)
                .setTitle('📋 Canal del Panel de Eventos Configurado')
                .setDescription(`✅ El canal asignado para el Panel interactivo de Eventos es: <#${targetChannel.id}> (\`${targetChannel.id}\`)\n\n💡 *Puedes enviar el panel allí escribiendo **\`!panel-eventos\`**.*`)
                .setFooter({ text: `${guildManager.resolveGuildVisuals(message.guild?.id).name} • Configuración Oficial de Eventos` })
                .setTimestamp();

            const confMsg = await message.channel.send({ embeds: [confEmbed] }).catch(() => null);
            if (confMsg) setTimeout(() => confMsg.delete().catch(() => { }), 8000);
            console.log(`🔧 [CONFIG] Canal del panel de eventos fijado en #${targetChannel.name || targetChannel.id} (${targetChannel.id}) por ${message.author.tag}`);
            return;
        }

        // 3. COMANDO: !panel-eventos / !paneleventos / !enviar-panel-eventos (Envía el panel interactivo de eventos)
        if (['!panel-eventos', '!panel-evento', '!paneleventos', '!panelevento', '!enviar-panel-eventos'].includes(command)) {
            await message.delete().catch(() => { });
            const hasStaff = await isStaffMember(message.member, message.guild, message.author.id);
            if (!hasStaff) return;

            const rawChannelId = args.slice(1).join(' ').match(/\d{17,20}/)?.[0];
            let targetChannel = message.mentions.channels.first();

            if (!targetChannel && rawChannelId) {
                targetChannel = message.guild.channels.cache.get(rawChannelId) ||
                    await client.channels.fetch(rawChannelId).catch(() => null);
            }

            if (!targetChannel) targetChannel = message.channel;

            const gId = message.guild?.id;
            const embed = buildEventosPanelEmbed(gId);
            const row = buildEventosPanelRow();
            const files = guildManager.resolveGuildVisuals(gId, 'eventos').files;

            await targetChannel.send({
                embeds: [embed],
                components: [row],
                files
            }).catch(e => console.error('Error al enviar panel de eventos:', e));

            console.log(`🎉 [PANEL EVENTOS] Panel interactivo de eventos enviado con éxito a #${targetChannel.name} por ${message.author.tag}`);
            return;
        }

        // ====================================================
        // COMANDOS DE CONSULTAS IA: !setcanal-consultas / !setcanal-consultas2
        // ====================================================
        // Configurar Canal Principal de Consultas IA (Staff)
        if (['!setcanal-consultas', '!setcanal-consulta', '!canalconsultas', '!canal-consultas', '!fijar-consultas'].includes(command)) {
            await message.delete().catch(() => { });
            if (!isBotOwner(message.author.id)) {
                return sendDeniedAccessMessage(message);
            }

            const rawChannelId = args.slice(1).join(' ').match(/\d{17,20}/)?.[0];
            let targetChannel = message.mentions.channels.first();

            if (!targetChannel && rawChannelId) {
                targetChannel = message.guild.channels.cache.get(rawChannelId) ||
                    await client.channels.fetch(rawChannelId).catch(() => null);
            }
            if (!targetChannel) targetChannel = message.channel;

            await updateConfig('CHANNEL_CONSULTAS_STAFF_ID', targetChannel.id, message.guild?.id);

            const confEmbed = new EmbedBuilder()
                .setColor(0x3498db)
                .setTitle('🛡️ Canal de Consultas IA (Staff) Configurado')
                .setDescription(`✅ El canal de consultas exclusivo para el **Staff** se ha establecido en: <#${targetChannel.id}> (\`${targetChannel.id}\`)`)
                .setFooter({ text: `${guildManager.resolveGuildVisuals(message.guild?.id).name} • Consultas IA Staff` })
                .setTimestamp();

            const confMsg = await message.channel.send({ embeds: [confEmbed] }).catch(() => null);
            if (confMsg) setTimeout(() => confMsg.delete().catch(() => { }), 8000);
            console.log(`🔧 [CONFIG] Canal de consultas Staff fijado en #${targetChannel.name || targetChannel.id} (${targetChannel.id}) por ${message.author.tag}`);
            return;
        }

        // Configurar Canal Secundario de Consultas IA (Usuarios / Comunidad)
        if (['!setcanal-consultas2', '!setcanal-consulta2', '!canalconsultas2', '!canal-consultas2', '!fijar-consultas2', '!setcanal-consultas-users', '!setcanal-consultas-usuarios'].includes(command)) {
            await message.delete().catch(() => { });
            if (!isBotOwner(message.author.id)) {
                return sendDeniedAccessMessage(message);
            }

            const rawChannelId = args.slice(1).join(' ').match(/\d{17,20}/)?.[0];
            let targetChannel = message.mentions.channels.first();

            if (!targetChannel && rawChannelId) {
                targetChannel = message.guild.channels.cache.get(rawChannelId) ||
                    await client.channels.fetch(rawChannelId).catch(() => null);
            }
            if (!targetChannel) targetChannel = message.channel;

            await updateConfig('CHANNEL_CONSULTAS_USERS_ID', targetChannel.id, message.guild?.id);

            const confEmbed = new EmbedBuilder()
                .setColor(0x9B59B6)
                .setTitle('👥 Canal de Consultas IA (Usuarios) Configurado')
                .setDescription(`✅ El canal de consultas para **Usuarios y Comunidad** se ha establecido en: <#${targetChannel.id}> (\`${targetChannel.id}\`)\n\n*(Ahora todos los miembros de la comunidad pueden consultar sus dudas de normativa libremente aquí).*`)
                .setFooter({ text: `${guildManager.resolveGuildVisuals(message.guild?.id).name} • Consultas IA Comunidad` })
                .setTimestamp();

            const confMsg = await message.channel.send({ embeds: [confEmbed] }).catch(() => null);
            if (confMsg) setTimeout(() => confMsg.delete().catch(() => { }), 8000);
            console.log(`🔧 [CONFIG] Canal 2 de consultas Usuarios fijado en #${targetChannel.name || targetChannel.id} (${targetChannel.id}) por ${message.author.tag}`);
            return;
        }

        // ====================================================
        // COMANDOS DE BIENVENIDAS: !setcanal-bienvenidas / !test-bienvenida
        // ====================================================
        if (['!setcanal-bienvenidas', '!setcanal-bienvenida', '!canal-bienvenidas', '!fijar-bienvenidas'].includes(command)) {
            await message.delete().catch(() => { });
            if (!isBotOwner(message.author.id)) {
                return sendDeniedAccessMessage(message);
            }

            const rawChannelId = args.slice(1).join(' ').match(/\d{17,20}/)?.[0];
            let targetChannel = message.mentions.channels.first();

            if (!targetChannel && rawChannelId) {
                targetChannel = message.guild.channels.cache.get(rawChannelId) ||
                    await client.channels.fetch(rawChannelId).catch(() => null);
            }
            if (!targetChannel) targetChannel = message.channel;

            await updateConfig('CHANNEL_BIENVENIDAS_ID', targetChannel.id, message.guild?.id);

            const confEmbed = new EmbedBuilder()
                .setColor(0xE74C3C)
                .setTitle('👋 Canal de Bienvenidas Configurado')
                .setDescription(`✅ Los mensajes de bienvenida con contenedor y banner se publicarán en: <#${targetChannel.id}> (\`${targetChannel.id}\`)\n\n💡 *Puedes probar cómo queda escribiendo **\`!test-bienvenida\`**.*`)
                .setFooter({ text: `${guildManager.resolveGuildVisuals(message.guild?.id).name} • Sistema Oficial de Bienvenidas` })
                .setTimestamp();

            const confMsg = await message.channel.send({ embeds: [confEmbed] }).catch(() => null);
            if (confMsg) setTimeout(() => confMsg.delete().catch(() => { }), 8000);
            console.log(`🔧 [CONFIG] Canal de bienvenidas fijado en #${targetChannel.name || targetChannel.id} (${targetChannel.id}) por ${message.author.tag}`);
            return;
        }

        if (['!bpruebas', '!test-bienvenida', '!probar-bienvenida', '!test-welcome', '!pbienvenida', '!bp'].includes(command)) {
            await message.delete().catch(() => { });
            if (!isBotOwner(message.author.id)) {
                return sendDeniedAccessMessage(message);
            }

            const targetMember = message.mentions.members.first() || message.member;
            const { welcomeEmbed, files } = buildWelcomeEmbed(targetMember, message.guild);

            await message.channel.send({
                content: `❗ **Bienvenid@,** <@${targetMember.id}> ❗ *(Mensaje de prueba)*`,
                embeds: [welcomeEmbed],
                files: files
            }).catch(e => console.error('Error al probar mensaje de bienvenida:', e));

            console.log(`✨ [TEST BIENVENIDA] Prueba de bienvenida enviada en #${message.channel.name} por ${message.author.tag}`);
            return;
        }

        // ====================================================
        // COMANDOS DE PLANTILLAS DE POSTULACIÓN
        // ====================================================
        // 1. Enviar / Fijar el panel de plantillas
        if (['!panel-plantillas', '!panel-plantilla', '!panelplantillas', '!panelplantilla', '!fijar-plantillas'].includes(command)) {
            await message.delete().catch(() => { });
            const hasStaff = await isStaffMember(message.member, message.guild, message.author.id);
            if (!hasStaff) return;

            const gId = message.guild?.id;
            const embed = buildPlantillasPanelEmbed(gId);
            const row = buildPlantillasPanelRow();
            const files = guildManager.resolveGuildVisuals(gId, 'plantillas').files;

            await message.channel.send({
                embeds: [embed],
                components: [row],
                files
            }).catch(e => console.error('Error al enviar panel de plantillas:', e));

            console.log(`📋 [PANEL PLANTILLAS] Panel de plantillas enviado por ${message.author.tag} en #${message.channel.name}`);
            return;
        }

        // 2. Reenviar última plantilla al ticket destino: !enviar <ID>
        if (['!enviar', '!mandar-plantilla', '!enviarplantilla'].includes(command)) {
            await message.delete().catch(() => { });
            const hasStaff = await isStaffMember(message.member, message.guild, message.author.id);
            if (!hasStaff) return;

            const lastPlantilla = lastGeneratedPlantillaByStaff.get(message.author.id);
            if (!lastPlantilla) {
                const warnMsg = await message.channel.send('⚠️ No tienes ninguna plantilla seleccionada recientemente. Selecciona una en el panel primero.').catch(() => null);
                if (warnMsg) setTimeout(() => warnMsg.delete().catch(() => { }), 5000);
                return;
            }

            const rawTargetId = args.slice(1).join(' ').match(/\d{17,20}/)?.[0];
            let targetChannel = message.mentions.channels.first();

            if (!targetChannel && rawTargetId) {
                targetChannel = message.guild.channels.cache.get(rawTargetId) ||
                    await client.channels.fetch(rawTargetId).catch(() => null);
            }

            if (!targetChannel) {
                const warnMsg = await message.channel.send('⚠️ **Uso:** `!enviar <#canal_ticket o ID>`').catch(() => null);
                if (warnMsg) setTimeout(() => warnMsg.delete().catch(() => { }), 5000);
                return;
            }

            const { embed, files, row } = buildPlantillaCardEmbed({
                plantillaKey: lastPlantilla.key,
                staffId: message.author.id,
                staffMention: `<@${message.author.id}>`,
                isTicket: true
            });

            await targetChannel.send({
                embeds: [embed],
                components: [row],
                files
            }).catch(e => console.error('Error al reenviar plantilla a ticket:', e));

            // Si la plantilla estaba en este canal, borrar el mensaje preview para dejar el canal limpio
            if (lastPlantilla.messageId && lastPlantilla.channelId === message.channel.id) {
                try {
                    const prevMsg = await message.channel.messages.fetch(lastPlantilla.messageId).catch(() => null);
                    if (prevMsg) await prevMsg.delete().catch(() => { });
                } catch (e) { }
            }

            lastGeneratedPlantillaByStaff.delete(message.author.id);

            const okMsg = await message.channel.send(`✅ **Plantilla ${lastPlantilla.emoji} ${lastPlantilla.nombre} enviada con éxito a <#${targetChannel.id}>.**`).catch(() => null);
            if (okMsg) setTimeout(() => okMsg.delete().catch(() => { }), 5000);
            return;
        }
    }

    // Si se envía un mensaje en el canal oficial de valoraciones de ESTE servidor, auto-sincronizar y actualizar su Top
    const gValChId = message.guild ? guildManager.getGuildConfig(message.guild.id).CHANNEL_VALORACIONES_ID : botConfig.CHANNEL_VALORACIONES_ID;
    if (gValChId && message.channel.id === gValChId) {
        const parsed = parseRatingFromMessage(message);
        if (parsed) {
            const gIdVal = message.guild?.id;
            const currentData = getStaffRatingsData(gIdVal);
            const existingRatings = currentData.ratings || [];
            const isDuplicate = existingRatings.some(r => r.id === parsed.id || (r.staffId === parsed.staffId && r.userId === parsed.userId && r.rating === parsed.rating && Math.abs(new Date(r.timestamp).getTime() - new Date(parsed.timestamp).getTime()) < 60000));
            if (!isDuplicate) {
                existingRatings.push(parsed);
                if (!currentData.staffList.includes(parsed.staffId)) {
                    currentData.staffList.push(parsed.staffId);
                }
                currentData.ratings = existingRatings;
                saveStaffRatingsData(currentData, gIdVal);
                await updateStaffTopRankingPanel(gIdVal).catch(() => { });
                guildManager.logGuild(message.guild, '⭐', `Valoración registrada para Staff ${parsed.staffTag} (${parsed.rating}/10)`);
            }
        }
    }

    // Detectar si un usuario ha enviado una plantilla de postulación rellenada en el chat/ticket
    if (message.author && !message.author.bot && message.author.id !== client.user.id && message.content && message.content.length > 50) {
        try {
            const formattedSubmission = buildSubmittedPostulacionEmbed({
                member: message.member || { id: message.author.id, user: message.author, guild: message.guild },
                text: message.content,
                attachments: Array.from(message.attachments.values()),
                guildId: message.guild?.id
            });

            if (formattedSubmission) {
                // Eliminar ÚNICAMENTE el mensaje de texto plano del usuario que postuló
                await message.delete().catch(() => { });

                // Buscar si ya existe una postulación de este usuario en el canal para editarla
                let existingPostMsg = null;
                try {
                    const fetchedMessages = await message.channel.messages.fetch({ limit: 40 }).catch(() => null);
                    if (fetchedMessages) {
                        existingPostMsg = fetchedMessages.find(m =>
                            m.author.id === client.user.id &&
                            m.embeds &&
                            m.embeds.length > 0 &&
                            m.embeds[0].footer?.text?.includes(message.author.id) &&
                            m.embeds[0].title?.includes('Presentada')
                        );
                    }
                } catch (findErr) { }

                if (existingPostMsg) {
                    // 1. Buscar y borrar con await TODOS los mensajes informativos anteriores del bot
                    try {
                        const msgsToDelete = await message.channel.messages.fetch({ limit: 20 }).catch(() => null);
                        if (msgsToDelete) {
                            const helpMsgs = msgsToDelete.filter(m =>
                                m.author.id === client.user.id &&
                                m.embeds &&
                                m.embeds.length > 0 &&
                                (m.embeds[0].description?.includes('modificar o corregir') || m.embeds[0].description?.includes('si necesitas'))
                            );
                            for (const [, hMsg] of helpMsgs) {
                                await hMsg.delete().catch(() => { });
                            }
                        }
                    } catch (delHelpErr) { }

                    // 2. EDITAR LA POSTULACIÓN YA ENVIADA
                    await existingPostMsg.edit({
                        content: `📩 **Postulación actualizada de <@${message.author.id}>**`,
                        embeds: [formattedSubmission.embed]
                    }).catch(() => null);

                    // 3. Mostrar mensaje temporal de confirmación (se borra en 5s)
                    const updateNotice = await message.channel.send({
                        content: `✅ <@${message.author.id}>, tu **postulación ha sido actualizada al instante** con la nueva información.`
                    }).catch(() => null);

                    if (updateNotice) {
                        setTimeout(async () => {
                            await updateNotice.delete().catch(() => { });

                            // 4. Volver a enviar el mensaje informativo permanente de ayuda posicionado al final
                            const helpEmbed = new EmbedBuilder()
                                .setColor(0x3498DB)
                                .setDescription(`ℹ️ <@${message.author.id}>, si necesitas **modificar o corregir alguna información**, simplemente **vuelve a enviar el formulario completo en este canal** y el bot actualizará tu postulación al instante.`);

                            await message.channel.send({ embeds: [helpEmbed] }).catch(() => null);
                        }, 5000);
                    }

                    console.log(`🔄 [POSTULACIÓN ACTUALIZADA] Postulación editada en vivo para ${message.author.tag} en #${message.channel.name || message.channel.id}`);
                    return;
                }

                // Si es nueva postulación, enviar el mensaje maquetado oficial
                const sentPostMsg = await message.channel.send({
                    content: `📩 **Nueva postulación recibida de <@${message.author.id}>**`,
                    embeds: [formattedSubmission.embed],
                    files: formattedSubmission.files
                }).catch(() => null);

                // Mensaje pequeño permanente de ayuda para el usuario
                if (sentPostMsg) {
                    const helpEmbed = new EmbedBuilder()
                        .setColor(0x3498DB)
                        .setDescription(`ℹ️ <@${message.author.id}>, si necesitas **modificar o corregir alguna información**, simplemente **vuelve a enviar el formulario completo en este canal** y el bot actualizará tu postulación al instante.`);

                    await message.channel.send({ embeds: [helpEmbed] }).catch(() => null);
                }

                console.log(`📋 [POSTULACIÓN RECIBIDA] Postulación maquetada y enviada con éxito para ${message.author.tag} en #${message.channel.name || message.channel.id}`);
                return;
            }
        } catch (postErr) {
            console.error('Error al procesar y maquetar postulación enviada por usuario:', postErr);
        }
    }

    if (message.author.id === client.user.id) return;
    await handleWhitelistMessage(message, 'messageCreate');
});

// Manejo de interacciones (Botones y Slash Commands)
client.on('interactionCreate', async (interaction) => {
    // ----------------------------------------------------
    // MANEJO DE SLASH COMMANDS (/admin, /config, etc.) -> 100% EFÍMERO ("Solo tú puedes verlo")
    // ----------------------------------------------------
    if (interaction.isChatInputCommand()) {
        const { commandName } = interaction;

        if (['admin', 'config'].includes(commandName)) {
            if (!isBotOwner(interaction.user.id)) {
                return interaction.reply({
                    content: '⛔ **Acceso denegado:** Este comando y panel son exclusivos del **Creador del Bot**.',
                    ephemeral: true
                });
            }

            const { adminEmbed, files } = buildAdminEmbed(interaction.user.id, interaction.guild?.id);
            return interaction.reply({
                embeds: [adminEmbed],
                files: files,
                ephemeral: true
            });
        }

        if (commandName === 'notificarstream') {
            const hasStaff = await isStaffMember(interaction.member, interaction.guild, interaction.user.id);
            if (!hasStaff) {
                return interaction.reply({
                    content: '❌ Solo los miembros de **Staff** o el **Creador** pueden usar este comando.',
                    ephemeral: true
                });
            }

            const gId = interaction.guild?.id;
            const embed = buildStreamPanelEmbed(gId);
            const row = buildStreamPanelRow();
            const files = guildManager.resolveGuildVisuals(gId, 'directos').files;

            await interaction.channel.send({
                embeds: [embed],
                components: [row],
                files
            });
            return interaction.reply({ content: '✅ Panel de directos enviado.', ephemeral: true });
        }

        if (commandName === 'estado') {
            const gId = interaction.guild?.id;
            const state = await fetchFiveMServerStatus();
            const embed = buildStatusEmbed(state, gId);
            const row = buildStatusActionRow(gId);
            const files = guildManager.resolveGuildVisuals(gId).files;

            return interaction.reply({ embeds: [embed], components: [row], files, ephemeral: true });
        }
    }

    // ----------------------------------------------------
    // SELECTOR DE STAFF: ABRIR MODAL DIRECTAMENTE AL ELEGIR
    // ----------------------------------------------------
    if (interaction.isStringSelectMenu() && interaction.customId === 'select_staff_to_rate') {
        const targetStaffId = interaction.values[0];

        // Obtener nombre desde la caché local de forma instantánea (0ms)
        const cachedMember = interaction.guild?.members?.cache?.get(targetStaffId);
        const staffDisplayName = cachedMember ? (cachedMember.displayName || cachedMember.user.username) : 'Staff';

        const modal = new ModalBuilder()
            .setCustomId(`modal_valorar_staff_${targetStaffId}`)
            .setTitle(`⭐ Valorar a ${staffDisplayName}`.slice(0, 45));

        const ratingInput = new TextInputBuilder()
            .setCustomId('input_staff_rating')
            .setLabel('Puntuación del 1 al 10')
            .setPlaceholder('Escribe tu puntuación: 10, 9, 8...')
            .setStyle(TextInputStyle.Short)
            .setRequired(true)
            .setMinLength(1)
            .setMaxLength(2);

        const commentInput = new TextInputBuilder()
            .setCustomId('input_staff_comment')
            .setLabel('Opinión sobre la atención recibida')
            .setPlaceholder('Describe cómo te atendió, rapidez, amabilidad o trato recibido...')
            .setStyle(TextInputStyle.Paragraph)
            .setRequired(true)
            .setMinLength(5)
            .setMaxLength(800);

        modal.addComponents(
            new ActionRowBuilder().addComponents(ratingInput),
            new ActionRowBuilder().addComponents(commentInput)
        );

        return interaction.showModal(modal).catch(err => {
            console.error('Error al mostrar modal de valoraciones:', err);
        });
    }

    // ----------------------------------------------------
    // SELECTOR DIRECTO EN TICKET (!plantillas): ELIMINA EL MENÚ Y ENVÍA LA PLANTILLA MENCIONANDO AL USUARIO
    // ----------------------------------------------------
    if (interaction.isStringSelectMenu() && interaction.customId.startsWith('select_send_plantilla_ticket_')) {
        const expectedStaffId = interaction.customId.replace('select_send_plantilla_ticket_', '');
        const isAllowed = interaction.user.id === expectedStaffId
            || isBotOwner(interaction.user.id)
            || interaction.member?.permissions?.has(PermissionFlagsBits.Administrator);
        if (!isAllowed) {
            return interaction.reply({
                embeds: [buildBrandedNoticeEmbed(interaction.guild, {
                    category: 'SISTEMA DE PLANTILLAS',
                    title: '⛔┃Acción Restringida',
                    description: 'Solo el Staff que abrió este selector puede elegir la plantilla.',
                    color: 0xE74C3C
                })],
                ephemeral: true
            }).catch(() => {});
        }

        const plantillaKey = interaction.values[0];
        const gId = interaction.guild?.id;
        const data = getPlantillasData(gId);
        const plantilla = data.plantillas?.[plantillaKey];
        if (!plantilla) {
            return interaction.reply({
                embeds: [buildBrandedNoticeEmbed(interaction.guild, {
                    category: 'SISTEMA DE PLANTILLAS',
                    title: '❌┃Plantilla No Encontrada',
                    description: 'No se encontró la plantilla seleccionada. Inténtalo de nuevo.',
                    color: 0xE74C3C
                })],
                ephemeral: true
            }).catch(() => {});
        }

        await interaction.deferUpdate().catch(() => {});
        // Borrar inmediatamente el selector para dejar el ticket 100% limpio
        await interaction.message.delete().catch(() => {});

        const targetUserId = await detectTicketOpenerId(interaction.channel, interaction.guild, interaction.user.id);
        const { embed, files, row } = buildPlantillaCardEmbed({
            plantillaKey,
            staffId: interaction.user.id,
            staffMention: `<@${interaction.user.id}>`,
            targetUserId,
            isTicket: true,
            guildId: gId
        });

        await interaction.channel.send({
            content: targetUserId ? `📩 <@${targetUserId}> — **Plantilla oficial de ${plantilla.emoji || '📋'} ${plantilla.nombre}** lista para rellenar:` : undefined,
            embeds: [embed],
            components: [row],
            files
        }).catch(err => console.error('⚠️ [PLANTILLAS] Error enviando plantilla en ticket:', err.message));
        return;
    }

    // SELECTOR DE VISTA PREVIA PRIVADA (BOTÓN "👁️ Ver Plantillas" DEL PANEL INFORMATIVO)
    // ----------------------------------------------------
    if (interaction.isStringSelectMenu() && interaction.customId === 'select_preview_plantilla') {
        const plantillaKey = interaction.values[0];
        const gId = interaction.guild?.id;
        const data = getPlantillasData(gId);
        const entries = Object.entries(data.plantillas || {});
        const plantilla = data.plantillas?.[plantillaKey];
        if (!plantilla) {
            return interaction.reply({ content: '❌ No se encontró esa plantilla.', ephemeral: true }).catch(() => {});
        }

        const vPrev = guildManager.resolveGuildVisuals(gId);
        const prevIcon = (vPrev.config?.LOGO_URL && /^https?:\/\//i.test(vPrev.config.LOGO_URL))
            ? vPrev.config.LOGO_URL.trim()
            : (interaction.guild?.iconURL?.({ size: 256, extension: 'png' }) || undefined);
        const rawContent = (plantilla.contenido || 'Sin contenido').replace(/```/g, '');
        const safeContent = rawContent.length > 3750 ? rawContent.slice(0, 3750) + '\n... (recortado)' : rawContent;

        const previewEmbed = new EmbedBuilder()
            .setColor(vPrev.color)
            .setAuthor({ name: `VISTA PREVIA DE PLANTILLA | ${vPrev.name}`, iconURL: prevIcon })
            .setTitle(`👁️ ${plantilla.emoji || '📋'} ${plantilla.nombre}`)
            .setDescription(
                `${plantilla.descripcion ? `> 📝 *${plantilla.descripcion}*\n\n` : ''}` +
                `\`\`\`text\n${safeContent}\n\`\`\``
            )
            .setFooter({ text: `${vPrev.name} • Vista previa privada (solo tú puedes verla) • Usa !plantillas en un ticket para enviarla` })
            .setTimestamp();

        const switchRow = new ActionRowBuilder().addComponents(
            new StringSelectMenuBuilder()
                .setCustomId('select_preview_plantilla')
                .setPlaceholder('👁️ Ver otra plantilla...')
                .addOptions(
                    entries.slice(0, 25).map(([k, p]) => ({
                        label: (p.nombre || k).slice(0, 100),
                        description: (p.descripcion || `Plantilla oficial de ${p.nombre || k}`).slice(0, 100),
                        value: k,
                        emoji: p.emoji || '📋',
                        default: k === plantillaKey
                    }))
                )
        );

        await interaction.update({
            content: '',
            embeds: [previewEmbed],
            components: [switchRow]
        }).catch(() => {});
        return;
    }

    // SELECTOR DE PLANTILLAS DE POSTULACIÓN (compatibilidad paneles anteriores)
    // ----------------------------------------------------
    if (interaction.isStringSelectMenu() && interaction.customId === 'select_plantilla_postulacion') {
        const plantillaKey = interaction.values[0];
        const gId = interaction.guild?.id;
        const data = getPlantillasData(gId);
        const plantilla = data.plantillas?.[plantillaKey];

        if (!plantilla) {
            return interaction.reply({
                content: '❌ No se encontró la plantilla solicitada.',
                ephemeral: true
            });
        }

        // Guardar como última plantilla seleccionada en memoria por este Staff en este servidor
        const staffSessionKey = `${gId || 'global'}:${interaction.user.id}`;
        const plantillaSession = {
            key: plantillaKey,
            nombre: plantilla.nombre,
            emoji: plantilla.emoji || '📋',
            contenido: plantilla.contenido,
            channelId: interaction.channelId,
            timestamp: Date.now()
        };
        lastGeneratedPlantillaByStaff.set(staffSessionKey, plantillaSession);

        // Crear un Embed estético tipo contenedor para el Staff
        const vPl = guildManager.resolveGuildVisuals(gId);
        const files = [...vPl.files];
        const plIconUrl = vPl.logoUrl || client.user.displayAvatarURL();

        const staffGuideEmbed = new EmbedBuilder()
            .setColor(vPl.color)
            .setAuthor({
                name: `SISTEMA DE PLANTILLAS • ${vPl.name}`,
                iconURL: plIconUrl
            })
            .setThumbnail(plIconUrl)
            .setTitle(`📂 Plantilla Seleccionada: ${plantilla.emoji || '📋'} ${plantilla.nombre}`)
            .setDescription(
                `👤 **Staff Activo:** <@${interaction.user.id}>\n` +
                `📋 **Plantilla lista:** \`${plantilla.nombre}\`\n\n` +
                `**¿Cómo enviar la plantilla al usuario / ticket?**\n` +
                `> 1️⃣ Copia el ID o menciona el canal del ticket (ej: \`#ticket-0123\`).\n` +
                `> 2️⃣ Escribe en este chat: \`!enviar <#canal_ticket o ID>\`\n\n` +
                `⏱️ *Esta sesión expirará en **30 segundos** y se cerrará automáticamente para mantener el panel limpio.*`
            )
            .setFooter({ text: `${vPl.name} • Gestión de Postulaciones` })
            .setTimestamp();

        // Actualizar el mensaje efímero con el contenedor decorado
        await interaction.update({
            content: '',
            embeds: [staffGuideEmbed],
            components: [],
            files: files
        }).catch(() => { });

        // Auto-eliminar a los 30 segundos si el staff no envía la plantilla
        setTimeout(() => {
            const currentSession = lastGeneratedPlantillaByStaff.get(staffSessionKey);
            if (currentSession && currentSession.timestamp === plantillaSession.timestamp) {
                lastGeneratedPlantillaByStaff.delete(staffSessionKey);
            }
            interaction.deleteReply().catch(() => { });
        }, 30000);

        return;
    }

    if (!interaction.isButton()) return;

    // ----------------------------------------------------
    // BOTÓN: COPIAR PLANTILLA DE POSTULACIÓN (CASILLA EFÍMERA LIMPIA)
    // ----------------------------------------------------
    if (interaction.customId.startsWith('btn_copiar_plantilla_')) {
        const plantillaKey = interaction.customId.replace('btn_copiar_plantilla_', '');
        const data = getPlantillasData(interaction.guild?.id);
        const plantilla = data.plantillas?.[plantillaKey];

        if (!plantilla || !plantilla.contenido) {
            return interaction.reply({
                content: '❌ No se pudo encontrar el contenido de esta plantilla.',
                ephemeral: true
            });
        }

        // Entregar el bloque de texto limpio en una respuesta efímera que solo ve quien pulsa el botón
        await interaction.reply({
            content: `📋 **Copia el siguiente texto para rellenar tu postulación de ${plantilla.emoji || '📋'} ${plantilla.nombre}:** *(Se cerrará en 10s)*\n\n` +
                `\`\`\`text\n` +
                `${plantilla.contenido.replace(/```/g, '')}\n` +
                `\`\`\``,
            ephemeral: true
        }).catch(() => { });

        // Auto-eliminar el mensaje efímero a los 10 segundos automáticamente
        setTimeout(() => {
            interaction.deleteReply().catch(() => { });
        }, 10000);
        return;
    }

    // ----------------------------------------------------
    // BOTÓN: ABRIR PANEL DE CONTROL ADMIN (!admin trigger) -> EFÍMERO ("Solo tú puedes verlo")
    // ----------------------------------------------------
    if (interaction.customId === 'btn_open_admin_panel') {
        if (!isBotOwner(interaction.user.id)) {
            return interaction.reply({
                content: '⛔ **Acceso denegado:** Este comando y panel son exclusivos del **Creador del Bot**.',
                ephemeral: true
            });
        }

        const { adminEmbed, files } = buildAdminEmbed(interaction.user.id, interaction.guild?.id);
        return interaction.reply({
            embeds: [adminEmbed],
            files: files,
            ephemeral: true
        });
    }

    // ----------------------------------------------------
    // BOTONES: NOTIFICAR DIRECTO (TWITCH / KICK / TIKTOK / GENERAL)
    // ----------------------------------------------------
    if (['btn_notificar_directo', 'btn_notificar_twitch', 'btn_notificar_kick', 'btn_notificar_tiktok'].includes(interaction.customId)) {
        // Responder a Discord DE INMEDIATO (dentro de los 3 segundos reglamentarios de la API de Discord)
        await interaction.deferReply({ ephemeral: true }).catch(() => { });

        try {
            const userId = interaction.user.id;
            let requestedPlatform = null;
            if (interaction.customId === 'btn_notificar_kick') requestedPlatform = 'Kick';
            else if (interaction.customId === 'btn_notificar_tiktok') requestedPlatform = 'TikTok';
            else if (interaction.customId === 'btn_notificar_twitch') requestedPlatform = 'Twitch';

            const streamersData = getStreamersData(interaction.guild?.id);
            let streamerInfo = streamersData[userId] || {};

            let targetStreamUrl = null;
            let activePlatform = requestedPlatform || 'Twitch';

            // 1. Buscar en perfil guardado según la plataforma solicitada
            if (requestedPlatform === 'Kick') {
                targetStreamUrl = streamerInfo.kickUrl || (streamerInfo.url && streamerInfo.url.includes('kick.com') ? streamerInfo.url : null);
            } else if (requestedPlatform === 'TikTok') {
                targetStreamUrl = streamerInfo.tiktokUrl || (streamerInfo.url && streamerInfo.url.includes('tiktok.com') ? streamerInfo.url : null);
            } else if (requestedPlatform === 'Twitch') {
                targetStreamUrl = streamerInfo.twitchUrl || (streamerInfo.url && (streamerInfo.url.includes('twitch.tv') || (!streamerInfo.url.includes('kick.com') && !streamerInfo.url.includes('tiktok.com'))) ? streamerInfo.url : null);
            }

            // 2. Si no tiene URL específica para la plataforma pulsada, comprobar su presencia/actividad en vivo en Discord
            if (!targetStreamUrl) {
                const streamingActivity = interaction.member?.presence?.activities?.find(act =>
                    act.type === ActivityType.Streaming ||
                    (act.url && (act.url.includes('twitch.tv') || act.url.includes('kick.com') || act.url.includes('youtube.com') || act.url.includes('tiktok.com')))
                );

                if (streamingActivity && streamingActivity.url) {
                    if (requestedPlatform === 'Kick' && streamingActivity.url.includes('kick.com')) {
                        targetStreamUrl = streamingActivity.url;
                    } else if (requestedPlatform === 'TikTok' && streamingActivity.url.includes('tiktok.com')) {
                        targetStreamUrl = streamingActivity.url;
                    } else if (requestedPlatform === 'Twitch' && (streamingActivity.url.includes('twitch.tv') || (!streamingActivity.url.includes('kick.com') && !streamingActivity.url.includes('tiktok.com')))) {
                        targetStreamUrl = streamingActivity.url;
                    } else {
                        targetStreamUrl = streamingActivity.url;
                        if (streamingActivity.url.includes('kick.com')) activePlatform = 'Kick';
                        else if (streamingActivity.url.includes('tiktok.com')) activePlatform = 'TikTok';
                        else activePlatform = 'Twitch';
                    }
                }
            }

            // 3. Fallback inteligente: si el streamer está registrado pero pulsó otro botón o tiene un canal general
            if (!targetStreamUrl) {
                if (streamerInfo.twitchUrl) {
                    targetStreamUrl = streamerInfo.twitchUrl;
                    activePlatform = 'Twitch';
                } else if (streamerInfo.kickUrl) {
                    targetStreamUrl = streamerInfo.kickUrl;
                    activePlatform = 'Kick';
                } else if (streamerInfo.tiktokUrl) {
                    targetStreamUrl = streamerInfo.tiktokUrl;
                    activePlatform = 'TikTok';
                } else if (streamerInfo.url) {
                    targetStreamUrl = streamerInfo.url;
                    if (targetStreamUrl.includes('kick.com')) activePlatform = 'Kick';
                    else if (targetStreamUrl.includes('tiktok.com')) activePlatform = 'TikTok';
                    else activePlatform = streamerInfo.platform || 'Twitch';
                }
            }

            // 4. Si el usuario no tiene ningún canal registrado
            if (!targetStreamUrl) {
                const vNoStr = guildManager.resolveGuildVisuals(interaction.guild?.id);
                const noStrIcon = (vNoStr.config?.LOGO_URL && /^https?:\/\//i.test(vNoStr.config.LOGO_URL))
                    ? vNoStr.config.LOGO_URL.trim()
                    : (interaction.guild?.iconURL?.({ size: 256, extension: 'png' }) || client.user.displayAvatarURL());
                const platLabel = requestedPlatform || 'directo';
                const platHeart = requestedPlatform === 'Kick' ? '💚' : (requestedPlatform === 'TikTok' ? '🩷' : '💜');

                const noChannelEmbed = new EmbedBuilder()
                    .setColor(vNoStr.color)
                    .setAuthor({
                        name: `SISTEMA DE STREAMERS | ${vNoStr.name}`,
                        iconURL: noStrIcon
                    })
                    .setThumbnail(noStrIcon)
                    .setTitle(`🔒┃Canal de ${platLabel} No Registrado`)
                    .setDescription(
                        `\u200B\n` +
                        `👋 Hola <@${interaction.user.id}>, todavía no tienes ningún canal de ${platHeart} **${platLabel}** vinculado en **${vNoStr.name}**.\n\n` +
                        `👑┃**Gestión Exclusiva del Creador del Bot**\n` +
                        `> El alta y registro de nuevos streamers es **exclusivo del Creador del Bot**.\n\n` +
                        `📩┃**¿Cómo registrar tu canal?**\n` +
                        `> Si eres creador de contenido oficial, habla directamente con <@${OWNER_ID}> y pásale el enlace de tu canal de **${platLabel}** para que te dé de alta en el sistema.`
                    )
                    .setFooter({
                        text: `${vNoStr.name} • Este mensaje se auto-eliminará en 10s`,
                        iconURL: noStrIcon
                    })
                    .setTimestamp();

                await interaction.editReply({
                    content: '',
                    embeds: [noChannelEmbed]
                }).catch(() => { });
                setTimeout(() => {
                    interaction.deleteReply().catch(() => { });
                }, 10000);
                return;
            }

            // Obtener el título en tiempo real desde la plataforma (Twitch/Kick/TikTok/Discord) o título guardado
            const gIdStream = interaction.guild?.id;
            const defaultPlatformTitle = requestedPlatform === 'Kick' ? streamerInfo.kickTitle : (requestedPlatform === 'TikTok' ? streamerInfo.tiktokTitle : (requestedPlatform === 'Twitch' ? streamerInfo.twitchTitle : streamerInfo.title));
            const liveTitle = await fetchLiveStreamTitle(targetStreamUrl, interaction.member, defaultPlatformTitle || streamerInfo.title, gIdStream);

            // Enviar notificación personalizada al canal oficial de streams de ESTE servidor
            const result = await sendStreamerNotification({
                userMention: `<@${userId}>`,
                streamUrl: targetStreamUrl,
                streamTitle: liveTitle,
                platform: activePlatform,
                avatarUrl: interaction.user.displayAvatarURL({ dynamic: true }),
                guildId: gIdStream
            });

            const targetChannelId = guildManager.getGuildConfig(gIdStream).CHANNEL_STREAMERS_ID || interaction.channelId;

            const vResStr = guildManager.resolveGuildVisuals(gIdStream);
            const resStrIcon = (vResStr.config?.LOGO_URL && /^https?:\/\//i.test(vResStr.config.LOGO_URL))
                ? vResStr.config.LOGO_URL.trim()
                : (interaction.guild?.iconURL?.({ size: 256, extension: 'png' }) || client.user.displayAvatarURL());

            if (result && result.success) {
                const lowPlat = activePlatform.toLowerCase();
                const platHeart = lowPlat.includes('kick') ? '💚' : (lowPlat.includes('tiktok') ? '🩷' : '💜');
                const platColor = lowPlat.includes('kick') ? 0x53FC18 : (lowPlat.includes('tiktok') ? 0xFE2C55 : 0x9146FF);

                const okStreamEmbed = new EmbedBuilder()
                    .setColor(platColor)
                    .setAuthor({
                        name: `SISTEMA DE STREAMERS | ${vResStr.name}`,
                        iconURL: resStrIcon
                    })
                    .setThumbnail(interaction.user.displayAvatarURL({ size: 256 }))
                    .setTitle(`${platHeart}┃¡Directo de ${activePlatform} Anunciado!`)
                    .setDescription(
                        `\u200B\n` +
                        `✨ ¡Tu transmisión en vivo ha sido publicada con éxito en **${vResStr.name}**!\n\n` +
                        `📋┃**Detalles del Anuncio**\n` +
                        `> 📢┃**Canal de publicación:** <#${targetChannelId}>\n\n` +
                        `> 🏷️┃**Título:** \`${liveTitle}\`\n\n` +
                        `> 🔗┃**Enlace:** [${targetStreamUrl}](${targetStreamUrl})\n\n` +
                        `🚀┃**¡Mucho éxito en tu directo, <@${userId}>!**`
                    )
                    .setFooter({
                        text: `${vResStr.name} • Este mensaje se auto-eliminará en 5s`,
                        iconURL: resStrIcon
                    })
                    .setTimestamp();

                await interaction.editReply({
                    content: '',
                    embeds: [okStreamEmbed]
                }).catch(() => { });

                setTimeout(() => {
                    interaction.deleteReply().catch(() => { });
                }, 5000);
                return;
            } else {
                const errStreamEmbed = new EmbedBuilder()
                    .setColor(0xE74C3C)
                    .setAuthor({
                        name: `SISTEMA DE STREAMERS | ${vResStr.name}`,
                        iconURL: resStrIcon
                    })
                    .setTitle('❌┃No se pudo publicar el anuncio')
                    .setDescription(
                        `\u200B\n` +
                        `> Hubo un error al enviar el anuncio en <#${targetChannelId}>.\n` +
                        `> Comprueba que el bot tiene permisos para enviar mensajes en ese canal.`
                    )
                    .setFooter({ text: `${vResStr.name} • Este mensaje se auto-eliminará en 5s`, iconURL: resStrIcon })
                    .setTimestamp();

                await interaction.editReply({
                    content: '',
                    embeds: [errStreamEmbed]
                }).catch(() => { });

                setTimeout(() => {
                    interaction.deleteReply().catch(() => { });
                }, 5000);
                return;
            }
        } catch (err) {
            console.error('Error al procesar botón de stream:', err);
            await interaction.editReply({
                embeds: [buildBrandedNoticeEmbed(interaction.guild, {
                    category: 'SISTEMA DE DIRECTOS',
                    title: '⚠️┃Error al Anunciar Directo',
                    description: 'Ocurrió un problema al enviar la notificación. Por favor inténtalo de nuevo en unos segundos.',
                    color: 0xE74C3C
                })]
            }).catch(() => { });

            setTimeout(() => {
                interaction.deleteReply().catch(() => { });
            }, 4000);
            return;
        }
    }

    // ----------------------------------------------------
    // BOTÓN: ABRIR SELECTOR DE STAFF PARA VALORAR
    // ----------------------------------------------------
    if (interaction.customId === 'btn_abrir_valoracion_staff') {
        const gId = interaction.guild?.id;
        const gVis = guildManager.resolveGuildVisuals(gId);
        const staffRoleId = resolveMainStaffRoleId(interaction.guild);

        // Sincronización automática en vivo con el rol principal EQUIPO DEL STAFF
        let ratingsData = getStaffRatingsData(gId);
        let staffIds = ratingsData.staffList || [];
        if (staffRoleId && interaction.guild) {
            // Si aún no hay lista o faltan miembros en caché, sincronizar al instante
            if (staffIds.length === 0) {
                await syncStaffListFromRole(interaction.guild, true).catch(() => {});
                ratingsData = getStaffRatingsData(gId);
                staffIds = ratingsData.staffList || [];
            } else {
                // Filtrado rápido contra la caché real del rol para reflejar altas/bajas al segundo
                const cachedRoleMembers = interaction.guild.members.cache.filter(m => !m.user.bot && m.roles.cache.has(staffRoleId));
                if (cachedRoleMembers.size > 0) {
                    const liveIds = Array.from(cachedRoleMembers.keys());
                    const currentSet = new Set(staffIds);
                    const needsSync = liveIds.length !== staffIds.length || liveIds.some(id => !currentSet.has(id));
                    if (needsSync) {
                        await syncStaffListFromRole(interaction.guild, true).catch(() => {});
                        ratingsData = getStaffRatingsData(gId);
                        staffIds = ratingsData.staffList || [];
                    }
                }
            }
        }

        if (staffIds.length === 0) {
            const emptyEmbed = buildBrandedNoticeEmbed(interaction.guild, {
                category: 'SISTEMA DE VALORACIONES',
                title: '⚠️┃Sin Staffs Disponibles',
                description:
                    `Todavía no hay miembros activos con el rol principal de Staff${staffRoleId ? ` (<@&${staffRoleId}>)` : ''} en **${gVis.name}**.\n\n` +
                    `> 🔄 *En cuanto un miembro reciba el rol oficial de Staff, aparecerá automáticamente en este menú.*`,
                color: 0xF39C12,
                footerText: `${gVis.name} • Solo tú puedes ver este aviso`
            });
            return interaction.reply({
                embeds: [emptyEmbed],
                ephemeral: true
            }).catch(() => {});
        }

        const options = [];
        for (const sId of staffIds) {
            let member = interaction.guild?.members?.cache?.get(sId);
            if (!member && interaction.guild) {
                member = await interaction.guild.members.fetch(sId).catch(() => null);
            }
            if (member?.user?.bot) continue;
            if (staffRoleId && member && !member.roles.cache.has(staffRoleId)) continue;

            const label = member ? (member.displayName || member.user.username) : `Staff (${sId})`;
            const description = member ? `@${member.user.tag || member.user.username}` : `Equipo de Staff • ${gVis.name}`;

            options.push({
                label: label.slice(0, 100),
                description: description.slice(0, 100),
                value: sId,
                emoji: '🛡️'
            });
        }

        options.sort((a, b) => a.label.localeCompare(b.label, 'es', { sensitivity: 'base' }));
        const finalOptions = options.slice(0, 25);

        if (finalOptions.length === 0) {
            const noActiveEmbed = buildBrandedNoticeEmbed(interaction.guild, {
                category: 'SISTEMA DE VALORACIONES',
                title: '⚠️┃Sin Staffs Activos',
                description: `No se encontraron miembros activos con el rol principal de Staff en **${gVis.name}** en este momento.`,
                color: 0xF39C12,
                footerText: `${gVis.name} • Solo tú puedes ver este aviso`
            });
            return interaction.reply({ embeds: [noActiveEmbed], ephemeral: true }).catch(() => {});
        }

        const selectMenu = new StringSelectMenuBuilder()
            .setCustomId('select_staff_to_rate')
            .setPlaceholder('🛡️ Elige al miembro de Staff que te atendió...')
            .addOptions(finalOptions);

        const row = new ActionRowBuilder().addComponents(selectMenu);
        const httpsIcon = (gVis.config?.LOGO_URL && /^https?:\/\//i.test(gVis.config.LOGO_URL))
            ? gVis.config.LOGO_URL.trim()
            : (interaction.guild?.iconURL?.({ size: 256, extension: 'png' }) || gVis.logoUrl);
        const selectFiles = (httpsIcon && /^https?:\/\//i.test(httpsIcon)) ? [] : gVis.files;

        const selectEmbed = new EmbedBuilder()
            .setColor(gVis.color)
            .setAuthor({
                name: `SISTEMA DE VALORACIONES • ${gVis.name}`,
                iconURL: httpsIcon
            })
            .setDescription(
                `👤 **Selecciona en el menú de abajo al Staff que deseas valorar:**\n\n` +
                `> 🛡️ Elige al miembro del equipo que te atendió y a continuación podrás puntuar su atención del **1 al 10** y dejar tu comentario.`
            )
            .setFooter({
                text: `${gVis.name} • Solo tú puedes ver este menú`,
                iconURL: httpsIcon
            });

        // Si el usuario ya tenía un selector abierto, limpiarlo antes de mostrar el nuevo
        const selectKey = (interaction.guildId || 'dm') + ':' + interaction.user.id;
        const existingSelect = pendingStaffRatingSelects.get(selectKey);
        if (existingSelect) {
            clearTimeout(existingSelect.timeoutId);
            existingSelect.interaction.deleteReply().catch(() => { });
            pendingStaffRatingSelects.delete(selectKey);
        }

        await interaction.reply({
            embeds: [selectEmbed],
            components: [row],
            files: selectFiles,
            ephemeral: true
        }).catch(() => { });

        // Auto-eliminar el selector efímero tras 60 segundos si no responde
        const timeoutId = setTimeout(() => {
            pendingStaffRatingSelects.delete(selectKey);
            interaction.deleteReply().catch(() => { });
        }, 60000);
        pendingStaffRatingSelects.set(selectKey, { interaction, timeoutId });
        return;
    }

    // BOTÓN CANCELAR SELECTOR DE !plantillas EN UN TICKET
    // ----------------------------------------------------
    if (interaction.customId.startsWith('btn_cancel_plantilla_ticket_')) {
        const expectedStaffId = interaction.customId.replace('btn_cancel_plantilla_ticket_', '');
        const isAllowed = interaction.user.id === expectedStaffId
            || isBotOwner(interaction.user.id)
            || interaction.member?.permissions?.has(PermissionFlagsBits.Administrator);
        if (!isAllowed) {
            return interaction.reply({
                embeds: [buildBrandedNoticeEmbed(interaction.guild, {
                    category: 'SISTEMA DE PLANTILLAS',
                    title: '⛔┃Acción Restringida',
                    description: 'Solo el Staff que abrió este selector puede cancelarlo.',
                    color: 0xE74C3C
                })],
                ephemeral: true
            }).catch(() => {});
        }
        await interaction.deferUpdate().catch(() => {});
        await interaction.message.delete().catch(() => {});
        return;
    }

    // BOTÓN "👁️ Ver Plantillas" EN EL PANEL INFORMATIVO (!panel-plantillas) -> VISTA PREVIA PRIVADA PARA STAFF
    // ----------------------------------------------------
    if (interaction.customId === 'btn_ver_plantillas_preview') {
        const hasStaff = isBotOwner(interaction.user.id) || await isStaffMember(interaction.member, interaction.guild, interaction.user.id);
        if (!hasStaff) {
            return interaction.reply({
                embeds: [buildBrandedNoticeEmbed(interaction.guild, {
                    category: 'SISTEMA DE PLANTILLAS',
                    title: '⛔┃Acceso Exclusivo de Staff',
                    description: 'Solo el equipo de **Staff** puede previsualizar las plantillas desde este panel.',
                    color: 0xE74C3C
                })],
                ephemeral: true
            }).catch(() => {});
        }

        const gId = interaction.guild?.id;
        if (gId && !guildManager.isPrimaryGuild(gId)) {
            await syncGuildPlantillasFromMongo(gId).catch(() => {});
        }
        const data = getPlantillasData(gId);
        const entries = Object.entries(data.plantillas || {});
        if (entries.length === 0) {
            return interaction.reply({
                embeds: [buildBrandedNoticeEmbed(interaction.guild, {
                    category: 'SISTEMA DE PLANTILLAS',
                    title: '⚠️┃Sin Plantillas Configuradas',
                    description: 'No hay plantillas configuradas todavía en este servidor.',
                    color: 0xF39C12
                })],
                ephemeral: true
            }).catch(() => {});
        }

        const vPrev = guildManager.resolveGuildVisuals(gId);
        const previewMenu = new StringSelectMenuBuilder()
            .setCustomId('select_preview_plantilla')
            .setPlaceholder('👁️ Selecciona una plantilla para ver su contenido...')
            .addOptions(
                entries.slice(0, 25).map(([k, p]) => ({
                    label: (p.nombre || k).slice(0, 100),
                    description: (p.descripcion || `Plantilla oficial de ${p.nombre || k}`).slice(0, 100),
                    value: k,
                    emoji: p.emoji || '📋'
                }))
            );

        const introIcon = (vPrev.config?.LOGO_URL && /^https?:\/\//i.test(vPrev.config.LOGO_URL))
            ? vPrev.config.LOGO_URL.trim()
            : (interaction.guild?.iconURL?.({ size: 256, extension: 'png' }) || undefined);
        const introEmbed = new EmbedBuilder()
            .setColor(vPrev.color)
            .setAuthor({ name: `VISOR DE PLANTILLAS | ${vPrev.name}`, iconURL: introIcon })
            .setTitle('👁️ Previsualización Privada de Plantillas')
            .setDescription(
                `Elige abajo la plantilla que quieras revisar para verificar su contenido exacto antes de enviarla.\n` +
                `> 💡 *Para enviarla a un usuario, escribe \`!plantillas\` directamente dentro de su ticket.*`
            )
            .setFooter({ text: `${vPrev.name} • Solo tú puedes ver este mensaje` });

        await interaction.reply({
            embeds: [introEmbed],
            components: [new ActionRowBuilder().addComponents(previewMenu)],
            ephemeral: true
        }).catch(() => {});
        return;
    }

    // ----------------------------------------------------
    // BOTÓN: ABRIR SELECTOR DE PLANTILLAS DE POSTULACIÓN (compatibilidad paneles anteriores)
    // ----------------------------------------------------
    if (interaction.customId === 'btn_abrir_selector_plantillas') {
        const hasStaff = await isStaffMember(interaction.member, interaction.guild, interaction.user.id);
        if (!hasStaff) {
            return interaction.reply({
                content: '❌ Solo los miembros del equipo de **Staff** o Administradores pueden gestionar plantillas de postulación.',
                ephemeral: true
            });
        }

        const data = getPlantillasData(interaction.guild?.id);
        const plantillasMap = data.plantillas || {};

        const options = [];
        for (const [key, p] of Object.entries(plantillasMap)) {
            options.push({
                label: p.nombre.slice(0, 100),
                description: (p.descripcion || `Plantilla oficial de ${p.nombre}`).slice(0, 100),
                value: key,
                emoji: p.emoji || '📋'
            });
        }

        if (options.length === 0) {
            options.push({
                label: 'WL-ORAL',
                description: 'Plantilla de Whitelist Oral',
                value: 'wl_oral',
                emoji: '🎙️'
            });
        }

        const selectMenu = new StringSelectMenuBuilder()
            .setCustomId('select_plantilla_postulacion')
            .setPlaceholder('📂 Selecciona la plantilla de postulación que necesitas...')
            .addOptions(options);

        const row = new ActionRowBuilder().addComponents(selectMenu);

        await interaction.reply({
            content: '📋 **Elige la plantilla que deseas generar en este chat o reenviar a un ticket:**',
            components: [row],
            ephemeral: true
        }).catch(() => { });

        // Auto-eliminar selector efímero en 60s
        setTimeout(() => {
            interaction.deleteReply().catch(() => { });
        }, 60000);
        return;
    }

    // ----------------------------------------------------
    // BOTÓN: ABRIR MODAL DE REGISTRAR SANCIÓN STAFF
    // ----------------------------------------------------
    if (interaction.customId === 'btn_abrir_modal_sancion') {
        const hasStaff = await isStaffMember(interaction.member, interaction.guild, interaction.user.id);
        if (!hasStaff) {
            return interaction.reply({
                content: '❌ Solo los miembros del equipo de **Staff** pueden registrar sanciones.',
                ephemeral: true
            });
        }

        const modal = new ModalBuilder()
            .setCustomId('modal_sancion_staff')
            .setTitle('SISTEMA DE SANCIONES');

        const inputTarget = new TextInputBuilder()
            .setCustomId('input_sancion_target')
            .setLabel('👤 Usuario Sancionado (@mención o ID)')
            .setPlaceholder('Ej: 1294687324545880127 o @usuario')
            .setStyle(TextInputStyle.Short)
            .setRequired(true);

        const inputPunishment = new TextInputBuilder()
            .setCustomId('input_sancion_punishment')
            .setLabel('⚖️ Sanción / Escenarios')
            .setPlaceholder('Ej: Permaban / Ban 7 días / Warn 1 / Mute')
            .setStyle(TextInputStyle.Short)
            .setRequired(true);

        const inputReason = new TextInputBuilder()
            .setCustomId('input_sancion_reason')
            .setLabel('📝 Breve Explicación de los Hechos')
            .setPlaceholder('Ej: Portaba un RPG en su inventario...')
            .setStyle(TextInputStyle.Paragraph)
            .setRequired(true);

        modal.addComponents(
            new ActionRowBuilder().addComponents(inputTarget),
            new ActionRowBuilder().addComponents(inputPunishment),
            new ActionRowBuilder().addComponents(inputReason)
        );

        return interaction.showModal(modal);
    }

    // ----------------------------------------------------
    // BOTÓN: ABRIR MODAL DE PUBLICAR EVENTO STAFF
    // ----------------------------------------------------
    if (interaction.customId === 'btn_abrir_modal_evento') {
        const hasStaff = await isStaffMember(interaction.member, interaction.guild, interaction.user.id);
        if (!hasStaff) {
            return interaction.reply({
                content: '❌ Solo los miembros del equipo de **Staff** pueden publicar eventos.',
                ephemeral: true
            });
        }

        const modal = new ModalBuilder()
            .setCustomId('modal_evento_staff')
            .setTitle('PUBLICAR EVENTO');

        const inputDescription = new TextInputBuilder()
            .setCustomId('input_evento_desc')
            .setLabel('📝 Mensaje del Evento')
            .setPlaceholder('Pega aquí todo el texto del evento tal cual. El bot lo reestructurará automáticamente.')
            .setStyle(TextInputStyle.Paragraph)
            .setRequired(true);

        modal.addComponents(
            new ActionRowBuilder().addComponents(inputDescription)
        );

        return interaction.showModal(modal);
    }

    // ----------------------------------------------------
    // BOTÓN: VER TOP / RANKING DE STAFF
    // ----------------------------------------------------
    if (interaction.customId === 'btn_ver_top_staff') {
        const ratingsData = getStaffRatingsData(interaction.guild?.id);
        const stats = ratingsData.stats || {};
        const validStaffList = ratingsData.staffList || [];
        const allIds = Array.from(new Set([...validStaffList, ...Object.keys(stats)]));
        const staffList = allIds
            .map(id => {
                const s = stats[id] || { staffTag: 'Staff', totalRatings: 0, sumRatings: 0, average: 0 };
                return { id, ...s };
            })
            .filter(s => (s.totalRatings || 0) > 0);

        staffList.sort((a, b) => (b.average - a.average) || (b.totalRatings - a.totalRatings));

        let desc = '';
        if (staffList.length === 0) {
            desc = '📭 *Todavía no hay miembros de Staff con valoraciones registradas.*';
        } else {
            staffList.slice(0, 25).forEach((s, idx) => {
                const medal = idx === 0 ? '🥇' : (idx === 1 ? '🥈' : (idx === 2 ? '🥉' : `\`#${idx + 1}\``));
                const ratingDisplay = `**${s.average}/10** ⭐`;
                const votesDisplay = `\`${s.totalRatings}\` ${s.totalRatings === 1 ? 'voto recibido' : 'votos recibidos'}`;
                desc += `${medal} <@${s.id}> • ${ratingDisplay}\n> 💬 Reseñas: ${votesDisplay}\n\n`;
            });
        }

        const vTop = guildManager.resolveGuildVisuals(interaction.guild?.id);
        const topEmbed = new EmbedBuilder().setColor(vTop.color)
            .setTitle(`🏆 Ranking de Atención de Staff • ${vTop.name}`)
            .setDescription(desc)
            .setFooter({ text: `${vTop.name} • Calidad de Soporte` })
            .setTimestamp();

        return interaction.reply({ embeds: [topEmbed], ephemeral: true });
    }

    // ----------------------------------------------------
    // BOTONES DEL SIMULADOR DE WHITELIST
    // ----------------------------------------------------
    const [action, type, targetUserId] = interaction.customId.split('_');
    if (type !== 'wl') return;

    const hasStaffPermission = await isStaffMember(interaction.member, interaction.guild, interaction.user.id);
    if (!hasStaffPermission) {
        return interaction.reply({
            content: '❌ Solo los miembros con el rol de **Staff** pueden utilizar estos botones.',
            ephemeral: true
        });
    }

    const targetUserMention = `<@${targetUserId}>`;
    const staffMention = `<@${interaction.user.id}>`;
    const isApproval = action === 'aprobar';

    // 1. Actualizar el contenedor original de la solicitud (como hace el bot King)
    const updatedEmbed = new EmbedBuilder()
        .setColor(isApproval ? 0x2ECC71 : 0xE74C3C)
        .setTitle(isApproval ? '📋 Whitelist Solicitud Aprobada' : '📋 Whitelist Solicitud Denegada')
        .setDescription(
            `**Solicitante:** ${targetUserMention} ha enviado una solicitud para 📋 **Whitelist**.\n\n` +
            `🎭 **¿QUÉ ES EL ROL?**\nEs interpretar un personaje ficticio siguiendo situaciones de la vida real.\n\n` +
            `❤️ **VALORACIÓN DE VIDA**\nSi me apuntan con un arma colaboro en todo sin objeciones.\n\n` +
            `────────────────────────────\n` +
            `**Solicitante:** ${targetUserMention}\n` +
            `**Decidido Por:** ${staffMention}\n` +
            `**Decisión:** ${isApproval ? 'Aprobada' : 'Denegada'}\n` +
            `**Decidido El:** ${new Date().toLocaleDateString()}\n` +
            `${isApproval ? '**Roles Concedidos:** @🟩 | WL' : '**Roles:** Sin cambios'}`
        );

    // Desactivar botones una vez decidido
    const disabledRow = new ActionRowBuilder().addComponents(
        new ButtonBuilder()
            .setCustomId('btn_done_1')
            .setLabel(isApproval ? 'Aprobada por ' + interaction.user.username : 'Denegada por ' + interaction.user.username)
            .setStyle(isApproval ? ButtonStyle.Success : ButtonStyle.Danger)
            .setDisabled(true)
    );

    await interaction.update({
        embeds: [updatedEmbed],
        components: [disabledRow]
    }).catch(() => { });
});

// ==========================================
// MANEJADOR DE MODALES (VALORACIONES, SANCIONES, EVENTOS)
// ==========================================
client.on('interactionCreate', async (interaction) => {
    if (!interaction.isModalSubmit()) return;

    // ----------------------------------------------------
    // PROCESAMIENTO: MODAL VALORAR STAFF
    // ----------------------------------------------------
    if (interaction.customId.startsWith('modal_valorar_staff_')) {
        await interaction.deferReply({ ephemeral: true }).catch(() => { });

        // Borrar al instante el menú de selección de Staff antes de publicar la confirmación
        const selectKey = (interaction.guildId || 'dm') + ':' + interaction.user.id;
        const pendingSelect = pendingStaffRatingSelects.get(selectKey);
        if (pendingSelect) {
            clearTimeout(pendingSelect.timeoutId);
            pendingStaffRatingSelects.delete(selectKey);
            await pendingSelect.interaction.deleteReply().catch(() => { });
        }

        try {
            const staffId = interaction.customId.replace('modal_valorar_staff_', '').trim();
            const rawRating = interaction.fields.getTextInputValue('input_staff_rating').trim();
            const comment = interaction.fields.getTextInputValue('input_staff_comment').trim();
            const numRating = parseInt(rawRating.replace(/[^0-9]/g, ''), 10);

            if (isNaN(numRating) || numRating < 1 || numRating > 10) {
                await interaction.editReply({
                    embeds: [buildBrandedNoticeEmbed(interaction.guild, {
                        category: 'SISTEMA DE VALORACIONES',
                        title: '⚠️┃Puntuación No Válida',
                        description: 'Por favor, introduce un número entero del **1 al 10** para valorar al Staff.',
                        color: 0xF39C12,
                        footerText: `${guildManager.resolveGuildVisuals(interaction.guild?.id).name} • Solo tú puedes ver este aviso`
                    })]
                }).catch(() => { });
                setTimeout(() => interaction.deleteReply().catch(() => { }), 4000);
                return;
            }

            let staffTag = 'Staff';
            let staffMention = staffId ? `<@${staffId}>` : 'Equipo de Staff';
            if (staffId && interaction.guild) {
                try {
                    const member = await interaction.guild.members.fetch(staffId).catch(() => null);
                    if (member) {
                        staffTag = member.user.tag || member.displayName;
                        staffMention = `<@${member.id}>`;
                    }
                } catch (e) { }
            }

            // Evitar auto-valoraciones
            if (staffId === interaction.user.id) {
                await interaction.editReply({
                    embeds: [buildBrandedNoticeEmbed(interaction.guild, {
                        category: 'SISTEMA DE VALORACIONES',
                        title: '⛔┃Acción No Permitida',
                        description: 'No puedes valorarte a ti mismo. La valoración debe ser para otro miembro del equipo de Staff.',
                        color: 0xE74C3C,
                        footerText: `${guildManager.resolveGuildVisuals(interaction.guild?.id).name} • Solo tú puedes ver este aviso`
                    })]
                }).catch(() => { });
                setTimeout(() => interaction.deleteReply().catch(() => { }), 4000);
                return;
            }

            // Guardar en la base de datos persistente EXCLUSIVA de este servidor
            const gId = interaction.guild?.id;
            const { entry, stats } = saveStaffRating({
                userId: interaction.user.id,
                userName: interaction.user.tag || interaction.user.username,
                staffId: staffId || 'staff_general',
                staffTag,
                rating: numRating,
                comment,
                guildId: gId
            });

            // Construir la tarjeta contenedor oficial con banner y logo de este servidor
            const { embed: cardEmbed, files: cardFiles } = buildStaffRatingCardEmbed({
                userMention: `<@${interaction.user.id}>`,
                userAvatar: interaction.user.displayAvatarURL({ dynamic: true }),
                staffMention,
                staffName: staffTag,
                rating: numRating,
                comment,
                average: stats.average,
                totalRatings: stats.totalRatings,
                guildId: gId
            });

            // Canal destino EXCLUSIVO de este servidor
            const gCfgVal = guildManager.getGuildConfig(gId);
            const targetChannelId = gCfgVal.CHANNEL_VALORACIONES_ID || interaction.channelId;
            const targetChannel = await client.channels.fetch(targetChannelId).catch(() => null);

            if (targetChannel) {
                await targetChannel.send({
                    embeds: [cardEmbed],
                    files: cardFiles
                }).catch((err) => {
                    console.error('Error al publicar valoración en el canal:', err);
                    return null;
                });
            }

            // Actualizar automáticamente el panel fijo de Tops SOLO en este servidor
            updateStaffTopRankingPanel(gId).catch(() => { });

            await interaction.editReply({
                embeds: [buildBrandedNoticeEmbed(interaction.guild, {
                    category: 'SISTEMA DE VALORACIONES',
                    title: '⭐┃¡Valoración Publicada con Éxito!',
                    description:
                        `¡Gracias por ayudar a mejorar la calidad del equipo!\n\n` +
                        `> 🛡️ **Staff valorado:** ${staffMention}\n` +
                        `> ⭐ **Puntuación enviada:** \`${numRating}/10\`\n` +
                        `> 📢 **Publicada en:** <#${targetChannelId}>`,
                    color: 0x2ECC71,
                    footerText: `${guildManager.resolveGuildVisuals(gId).name} • Solo tú puedes ver esta confirmación`
                })]
            }).catch(() => { });

            setTimeout(() => {
                interaction.deleteReply().catch(() => { });
            }, 5000);
            return;
        } catch (err) {
            console.error('Error al procesar modal de valoración:', err);
            await interaction.editReply({
                embeds: [buildBrandedNoticeEmbed(interaction.guild, {
                    category: 'SISTEMA DE VALORACIONES',
                    title: '❌┃Error al Registrar Valoración',
                    description: 'Ocurrió un error inesperado al registrar tu valoración. Por favor, inténtalo de nuevo.',
                    color: 0xE74C3C
                })]
            }).catch(() => { });
            setTimeout(() => {
                interaction.deleteReply().catch(() => { });
            }, 4000);
            return;
        }
    }

    // ----------------------------------------------------
    // PROCESAMIENTO: MODAL SANCIONAR USUARIO STAFF
    // ----------------------------------------------------
    if (interaction.customId === 'modal_sancion_staff') {
        await interaction.deferReply({ ephemeral: true }).catch(() => { });

        try {
            const rawTarget = interaction.fields.getTextInputValue('input_sancion_target').trim();
            const punishment = interaction.fields.getTextInputValue('input_sancion_punishment').trim();
            const reason = interaction.fields.getTextInputValue('input_sancion_reason').trim();
            let involvedStaff = `<@${interaction.user.id}>`;
            let imageUrl = '';
            try { involvedStaff = interaction.fields.getTextInputValue('input_sancion_staff').trim() || involvedStaff; } catch (_) { }
            try { imageUrl = interaction.fields.getTextInputValue('input_sancion_image').trim() || ''; } catch (_) { }

            const targetId = rawTarget.replace(/[<@!>]/g, '').trim();
            let targetTag = rawTarget;
            if (targetId && interaction.guild) {
                try {
                    const member = await interaction.guild.members.fetch(targetId).catch(() => null);
                    if (member) targetTag = member.user.tag || member.displayName;
                } catch (e) { }
            }

            const sancionId = Date.now().toString().slice(-4);
            const gIdSan = interaction.guild?.id || null;

            // Si no proporcionó enlace de imagen, poner al Staff en estado de espera para que la adjunte en el chat
            if (!imageUrl || (!imageUrl.startsWith('http://') && !imageUrl.startsWith('https://'))) {
                pendingSancionesAwaitingImage.set(interaction.user.id, {
                    id: sancionId,
                    reporterId: interaction.user.id,
                    reporterTag: interaction.user.tag || interaction.user.username,
                    targetId,
                    targetTag,
                    reason,
                    punishment,
                    involvedStaff,
                    channelId: interaction.channelId,
                    guildId: gIdSan,
                    expiresAt: Date.now() + 60000 // 60 segundos
                });

                console.log(`\n⏳ [SANCIÓN EN ESPERA DE FOTO] Staff ${interaction.user.tag} (${interaction.user.id}) ha rellenado el formulario #${sancionId}. Esperando captura en el chat...`);

                await interaction.editReply({
                    embeds: [buildBrandedNoticeEmbed(interaction.guild, {
                        category: 'SISTEMA DE SANCIONES',
                        title: `📸┃Expediente #${sancionId} Registrado`,
                        description:
                            `👉 **Pega o sube la captura de prueba en este chat** en los próximos **60 segundos** para publicarla automáticamente.\n\n` +
                            `> ℹ️ *Si no tienes captura, escribe \`sin foto\` y el acta se publicará sin imagen.*`
                    })]
                }).catch(() => { });

                setTimeout(() => {
                    interaction.deleteReply().catch(() => { });
                }, 15000);
                return;
            }

            // Si proporcionó enlace de imagen, publicar el acta directamente
            const sancionObj = {
                id: sancionId,
                reporterId: interaction.user.id,
                reporterTag: interaction.user.tag || interaction.user.username,
                targetId,
                targetTag,
                reason,
                punishment,
                involvedStaff: involvedStaff || `<@${interaction.user.id}>`,
                imageUrl,
                channelId: interaction.channelId,
                guildId: gIdSan
            };

            await saveSancionRecord(sancionObj, gIdSan);

            const { embeds, embed, files } = buildSancionCardEmbed(sancionObj);
            const gCfgSan = guildManager.getGuildConfig(interaction.guild?.id);
            const targetChannelId = gCfgSan.CHANNEL_SANCIONES_ID || interaction.channelId;
            const targetChannel = await client.channels.fetch(targetChannelId).catch(() => interaction.channel);

            await targetChannel.send({ embeds: embeds || [embed], files }).catch(e => console.error('Error al enviar sancion:', e));

            await interaction.editReply({
                embeds: [buildBrandedNoticeEmbed(interaction.guild, {
                    category: 'SISTEMA DE SANCIONES',
                    title: `✅┃Expediente #${sancionId} Publicado`,
                    description: `El acta de sanción ha sido registrada y publicada correctamente en <#${targetChannelId}>.`,
                    color: 0x2ECC71
                })]
            }).catch(() => { });

            setTimeout(() => {
                interaction.deleteReply().catch(() => { });
            }, 4000);
            return;
        } catch (err) {
            console.error('Error al procesar modal de sancion:', err);
            await interaction.editReply({
                embeds: [buildBrandedNoticeEmbed(interaction.guild, {
                    category: 'SISTEMA DE SANCIONES',
                    title: '❌┃Error al Procesar Sanción',
                    description: 'Ocurrió un error al procesar el acta de sanción. Inténtalo de nuevo.',
                    color: 0xE74C3C
                })]
            }).catch(() => { });
            setTimeout(() => {
                interaction.deleteReply().catch(() => { });
            }, 4000);
            return;
        }
    }

    // ----------------------------------------------------
    // PROCESAMIENTO: MODAL PUBLICAR EVENTO STAFF
    // ----------------------------------------------------
    if (interaction.customId === 'modal_evento_staff') {
        await interaction.deferReply({ ephemeral: true }).catch(() => { });

        try {
            const description = interaction.fields.getTextInputValue('input_evento_desc').trim();
            const eventoId = Date.now().toString().slice(-4);

            pendingEventosAwaitingImage.set(interaction.user.id, {
                id: eventoId,
                reporterId: interaction.user.id,
                reporterTag: interaction.user.tag || interaction.user.username,
                title: '',
                description,
                ping: '@everyone',
                channelId: interaction.channelId,
                guildId: interaction.guild?.id || null,
                expiresAt: Date.now() + 60000 // 60 segundos
            });

            console.log(`\n⏳ [EVENTO EN ESPERA DE FLYER] Staff ${interaction.user.tag} (${interaction.user.id}) ha rellenado el formulario de evento #${eventoId}. Esperando cartel en el chat...`);

            await interaction.editReply({
                embeds: [buildBrandedNoticeEmbed(interaction.guild, {
                    category: 'SISTEMA DE EVENTOS',
                    title: '🎉┃Mensaje del Evento Registrado',
                    description:
                        `👉 **Pega o sube el cartel / flyer / foto del evento en este chat** en los próximos **60 segundos** para publicarlo automáticamente.\n\n` +
                        `> ℹ️ *Si no tienes cartel, escribe \`sin foto\` y se publicará de inmediato.*`
                })]
            }).catch(() => { });

            setTimeout(() => {
                interaction.deleteReply().catch(() => { });
            }, 15000);
            return;
        } catch (err) {
            console.error('Error al procesar modal de evento:', err);
            await interaction.editReply({
                embeds: [buildBrandedNoticeEmbed(interaction.guild, {
                    category: 'SISTEMA DE EVENTOS',
                    title: '❌┃Error al Procesar Evento',
                    description: 'Ocurrió un error al procesar el evento. Inténtalo de nuevo.',
                    color: 0xE74C3C
                })]
            }).catch(() => { });
            setTimeout(() => {
                interaction.deleteReply().catch(() => { });
            }, 4000);
            return;
        }
    }
});

// Cuando el bot oficial de solicitudes edita el mensaje (Envío instantáneo)
client.on('messageUpdate', async (oldMessage, newMessage) => {
    if (newMessage.author && newMessage.author.id === client.user.id) return;
    if (newMessage.channel && newMessage.channel.id === botConfig.CHANNEL_SOLICITUDES_ID) {
        console.log(`✏️ [WL ACTUALIZADA] Formulario actualizado en #${newMessage.channel.name} por ${newMessage.author ? newMessage.author.tag : 'Usuario'}`);
    }
    await handleWhitelistMessage(newMessage, 'messageUpdate (instantáneo)');
});

// ==========================================
// 6. DETECCIÓN AUTOMÁTICA DE STREAMERS (PRESENCE UPDATE)
// ==========================================
client.on('presenceUpdate', async (oldPresence, newPresence) => {
    try {
        if (!newPresence || !newPresence.user || newPresence.user.bot) return;

        // Buscar si el usuario tiene una actividad de Streaming
        const streamingActivity = newPresence.activities.find(act =>
            act.type === ActivityType.Streaming ||
            (act.url && (act.url.includes('twitch.tv') || act.url.includes('kick.com') || act.url.includes('youtube.com')))
        );

        if (!streamingActivity) return;

        // Comprobar si ya estaba streameando antes para no repetir el aviso
        const oldStreamingActivity = oldPresence?.activities?.find(act =>
            act.type === ActivityType.Streaming ||
            (act.url && (act.url.includes('twitch.tv') || act.url.includes('kick.com') || act.url.includes('youtube.com')))
        );

        if (oldStreamingActivity && oldStreamingActivity.url === streamingActivity.url) {
            return; // Ya estaba en directo con el mismo stream
        }

        // Anti-spam Cooldown: 3 horas por streamer y por servidor
        const gIdPres = newPresence.guild?.id;
        const userId = newPresence.userId;
        const cooldownKey = `${gIdPres || 'global'}:${userId}`;
        const lastNotified = streamerCooldowns.get(cooldownKey);
        if (lastNotified && Date.now() - lastNotified < 3 * 60 * 60 * 1000) {
            return;
        }

        // Si se configuró un rol de streamer específico en ESTE servidor, comprobar que el usuario lo tenga
        const gCfgPres = guildManager.getGuildConfig(gIdPres);
        const guildStreamerRoleId = gCfgPres.ROLE_STREAMER_ID || (guildManager.isPrimaryGuild(gIdPres) ? (botConfig.ROLE_STREAMER_ID || '') : '');
        if (guildStreamerRoleId) {
            const member = newPresence.member || await newPresence.guild.members.fetch(userId).catch(() => null);
            if (!member || !member.roles.cache.has(guildStreamerRoleId)) {
                return;
            }
        }

        const vPres = guildManager.resolveGuildVisuals(newPresence.guild?.id);
        const streamUrl = streamingActivity.url || `https://twitch.tv/${streamingActivity.name || ''}`;
        const streamTitle = streamingActivity.details || streamingActivity.name || `Roleplay en directo en ${vPres.name} \uD83C\uDDEA\uD83C\uDDF8`;

        // Detectar plataforma
        let platform = 'Twitch';
        if (streamUrl.includes('kick.com')) platform = 'Kick';
        else if (streamUrl.includes('youtube.com') || streamUrl.includes('youtu.be')) platform = 'YouTube';
        else if (streamUrl.includes('tiktok.com')) platform = 'TikTok';

        const userMention = `<@${userId}>`;
        const avatarUrl = newPresence.user.displayAvatarURL({ dynamic: true });

        const result = await sendStreamerNotification({
            userMention,
            streamUrl,
            streamTitle,
            platform,
            avatarUrl,
            guildId: newPresence.guild?.id
        });

        if (result && result.success) {
            streamerCooldowns.set(cooldownKey, Date.now());
        }
    } catch (err) {
        console.error('Error en presenceUpdate de streamers:', err);
    }
});

// ==========================================
// EVENTO: BIENVENIDAS DE NUEVOS MIEMBROS (guildMemberAdd)
// ==========================================
client.on('guildMemberAdd', async (member) => {
    try {
        if (!member || member.user.bot) return;
        await sendWelcomeMessage(member);
    } catch (err) {
        console.error('❌ Error en evento guildMemberAdd:', err);
    }
});

// ==========================================
// 7. CONSOLA DE COMANDOS INTERACTIVA DESDE CMD / TERMINAL
const readline = require('readline');

if (process.stdin.isTTY) {
    try {
        const rl = readline.createInterface({
            input: process.stdin,
            output: process.stdout
        });

        rl.on('line', async (line) => {
            const input = line.trim().toLowerCase();
            if (!input) return;

            // Comando para borrar mensajes del bot en el canal de WL
            if (['limpiar', 'limpiar-wl', 'clear-wl', 'borrar-wl', 'borrar-bot', 'clean', 'cls'].includes(input)) {
                console.log('\n🧹 [CMD] Buscando y eliminando todos los mensajes enviados por el bot en el canal de Whitelist...');
                try {
                    const channelId = botConfig.CHANNEL_SOLICITUDES_ID || '1517530849661288455';
                    const channel = await client.channels.fetch(channelId).catch(() => null);
                    if (!channel) {
                        console.log(`❌ [CMD] No se pudo acceder al canal de solicitudes (${channelId}).`);
                        return;
                    }

                    const messages = await channel.messages.fetch({ limit: 100 }).catch(() => null);
                    if (!messages || messages.size === 0) {
                        console.log('ℹ️ [CMD] No hay mensajes en el canal.');
                        return;
                    }

                    let deletedCount = 0;
                    for (const [, msg] of messages) {
                        if (msg.author.id === client.user.id) {
                            await msg.delete().catch(() => { });
                            deletedCount++;
                        }
                    }

                    console.log(`✅ [CMD] ¡Se han eliminado con éxito ${deletedCount} mensajes del bot en #${channel.name}!\n`);
                } catch (err) {
                    console.error('❌ [CMD] Error al limpiar mensajes:', err.message);
                }
                return;
            }

            // Comando para limpiar en solicitudes y aprobados
            if (['limpiar-todo', 'clear-all', 'borrar-todo'].includes(input)) {
                console.log('\n🧹 [CMD] Limpiando mensajes del bot en todos los canales de Whitelist...');
                const channelsToClean = [
                    botConfig.CHANNEL_SOLICITUDES_ID || '1517530849661288455',
                    botConfig.CHANNEL_APROBADOS_ID || '1550880724930797610'
                ].filter(Boolean);

                for (const cId of channelsToClean) {
                    try {
                        const channel = await client.channels.fetch(cId).catch(() => null);
                        if (channel) {
                            const messages = await channel.messages.fetch({ limit: 100 }).catch(() => null);
                            let count = 0;
                            if (messages) {
                                for (const [, msg] of messages) {
                                    if (msg.author.id === client.user.id) {
                                        await msg.delete().catch(() => { });
                                        count++;
                                    }
                                }
                            }
                            console.log(`✅ [CMD] Eliminados ${count} mensajes en #${channel.name}`);
                        }
                    } catch (e) { }
                }
                console.log('✨ [CMD] Limpieza global completada.\n');
                return;
            }

            // Estadísticas de IA en tiempo real
            if (['stats', 'ia-stats', 'estado-ia'].includes(input)) {
                const data = getAiFeedbackData();
                console.log(`\n📊 [CMD STATS IA] Muestras totales: ${data.totalSamples || 0} | Aprobadas: ${data.approvedSamples || 0} | Denegadas: ${data.deniedSamples || 0}`);
                console.log(`🤖 Clichés IA calibrados: ${Object.keys(data.learnedClichés || {}).length} | Patrones humanos: ${Object.keys(data.learnedHumanPatterns || {}).length}\n`);
                return;
            }

            // Re-escanear historial bajo demanda
            if (['scan', 'escanear'].includes(input)) {
                console.log('\n🔄 [CMD] Iniciando escaneo de calibración histórica...');
                await autoBootstrapChannelHistory();
                return;
            }

            // Estado de entrevistas de voz activas
            if (['entrevistas', 'voz', 'voice'].includes(input)) {
                console.log(`\n🎙️ [CMD VOZ] Entrevistas de voz activas: ${activeVoiceInterviews.size}`);
                activeVoiceInterviews.forEach((session, guildId) => {
                    const dur = Math.round((Date.now() - session.startTime) / 1000);
                    console.log(`  -> Guild ${guildId} | Postulante: ${session.targetTag} (${session.targetUserId}) | Duración: ${dur}s | Frases capturadas: ${session.transcripts.length}`);
                });
                console.log('');
                return;
            }

            // Desconectar forzosamente al bot de canales de voz
            if (['salir-voz', 'desconectar-voz', 'kick-voz'].includes(input)) {
                activeVoiceInterviews.forEach((session, gId) => {
                    try { if (session.connection) session.connection.destroy(); } catch (e) { }
                });
                activeVoiceInterviews.clear();
                console.log('👋 [CMD] Bot desconectado de todos los canales de voz.\n');
                return;
            }

            // Ayuda
            if (['ayuda', 'help', '?'].includes(input)) {
                console.log('\n📋 [COMANDOS DISPONIBLES EN LA TERMINAL / CMD]:');
                console.log('  • limpiar        -> Borra todos los mensajes que el bot envió en el canal de solicitudes');
                console.log('  • limpiar-todo   -> Borra mensajes del bot en solicitudes y aprobados');
                console.log('  • scan           -> Vuelve a escanear el historial para calibrar la IA');
                console.log('  • stats          -> Muestra las estadísticas de aprendizaje del bot');
                console.log('  • entrevistas    -> Muestra si hay entrevistas de voz activas');
                console.log('  • salir-voz      -> Desconecta al bot de cualquier canal de voz');
                console.log('  • salir          -> Apaga el bot de forma segura\n');
                return;
            }

            if (['salir', 'exit', 'stop'].includes(input)) {
                console.log('👋 [CMD] Apagando el bot...');
                client.destroy();
                process.exit(0);
            }
        });
    } catch (e) { }
}

// ==========================================
// 8. ARRANQUE DEL CLIENTE DISCORD Y BASE DE DATOS
// ==========================================
async function startBot() {
    const tokenToUse = (process.env.DISCORD_TOKEN || '').trim();
    if (!tokenToUse) {
        console.error('❌ [ERROR CRÍTICO] La variable de entorno DISCORD_TOKEN no está configurada.');
        return;
    }

    try {
        await initDatabase();
    } catch (e) {
        console.error('⚠️ [DB INIT ERROR]:', e.message);
    }

    console.log('🔑 [DISCORD] Conectando a la API de Discord...');
    console.log(`🔑 [DISCORD] Longitud del Token: ${tokenToUse.length} caracteres.`);

    async function tryLogin(attempt = 1) {
        try {
            console.log(`🔄 [DISCORD] Intento de conexión #${attempt}...`);
            await client.login(tokenToUse);
            console.log('✅ [DISCORD] Promesa client.login resuelta con éxito.');
        } catch (err) {
            console.error(`❌ [ERROR LOGIN DISCORD - Intento #${attempt}]:`, err.message || err);
            const retryDelay = Math.min(attempt * 5000, 30000);
            console.log(`⏳ [DISCORD] Reintentando conexión en ${retryDelay / 1000}s...`);
            setTimeout(() => tryLogin(attempt + 1), retryDelay);
        }
    }

    tryLogin(1);

    // Sistema independiente de alerta de soporte por voz
    try {
        const initSoporteAlert = require('./soporteAlert');
        initSoporteAlert(client);
    } catch (alertErr) {
        console.error('⚠️ [SOPORTE ALERT ERROR]:', alertErr.message);
    }

    // Sistema independiente de Asistente Virtual Inteligente de Tickets
    try {
        const initAsistenteTickets = require('./asistenteTickets');
        initAsistenteTickets(client);
    } catch (ticketsErr) {
        console.error('⚠️ [ASISTENTE TICKETS ERROR]:', ticketsErr.message);
    }

    // Sistema independiente de Consultas IA para Staff
    try {
        const initConsultasAI = require('./consultasAI');
        initConsultasAI(client);
    } catch (consultasErr) {
        console.error('⚠️ [CONSULTAS AI ERROR]:', consultasErr.message);
    }

    // Sistema independiente de Detección Automática de Ascensos y Descensos de Staff
    try {
        const initStaffRanks = require('./staffRanks');
        initStaffRanks(client);
    } catch (ranksErr) {
        console.error('⚠️ [STAFF RANKS ERROR]:', ranksErr.message);
    }

    // Sistema independiente de Dashboards de Estado en Vivo (!panel-servicios, !panel-locucion, !panel-tickets)
    try {
        const initStatusDashboards = require('./statusDashboards');
        initStatusDashboards(client);
    } catch (dashErr) {
        console.error('⚠️ [DASHBOARDS ERROR]:', dashErr.message);
    }

    // Sistema independiente de Formularios y Revisión de Whitelist (!panel-wl, !setwl-canal, !setwl-roles, !wl-config)
    try {
        const { initWhitelistSystem } = require('./whitelistSystem');
        initWhitelistSystem(client, {
            sendApprovedNotification,
            sendDeniedNotification,
            runAntiIaAudit: async ({ channel, reviewMessageId, applicantMention, textToAudit, guild }) => {
                try {
                    const v = guildManager.resolveGuildVisuals(guild?.id);
                    const serverName = v.name || 'VALLECAS RP';
                    const logoPath = getLogoPath();
                    const files = [];
                    let iconURL = guild?.iconURL?.({ size: 256 }) || client.user.displayAvatarURL();
                    if (guildManager.isPrimaryGuild(guild?.id) && fs.existsSync(logoPath)) {
                        files.push(new AttachmentBuilder(logoPath, { name: 'logo.png' }));
                        iconURL = 'attachment://logo.png';
                    }

                    const loadingEmbed = new EmbedBuilder()
                        .setColor(0x3498DB)
                        .setAuthor({ name: `AUDITORÍA DE WHITELIST • ${serverName}`, iconURL })
                        .setDescription(
                            `👤 **Solicitante:** ${applicantMention}\n` +
                            `⚙️ **Estado:** \`🔄 Analizando respuestas y narrativa con IA...\`\n` +
                            `⏳ *Consultando modelos de lenguaje y comprobando normativas...*`
                        );

                    const sentAuditMsg = await channel.send({ embeds: [loadingEmbed], files }).catch(() => null);
                    const analysis = await analyzeTextForAI(textToAudit);
                    const bar = buildProgressBar(analysis.aiScore, 10);

                    let embedColor = 0x2ECC71;
                    if (analysis.aiScore >= 75) embedColor = 0xE74C3C;
                    else if (analysis.aiScore >= 40) embedColor = 0xF1C40F;

                    let descText = `👤 **Solicitante:** ${applicantMention}\n` +
                        `📊 **Probabilidad IA:** ${analysis.statusEmoji} \`${analysis.aiScore}%\` \`[${bar}]\`\n` +
                        `🧠 **Motor Local:** 🤖 \`${analysis.localAiScore}% IA\` • 👤 \`${analysis.localHumanScore}% Humano\`\n` +
                        `📄 **Diagnóstico:** ${analysis.statusLabel}`;

                    if (analysis.detectedPatterns && analysis.detectedPatterns.length > 0) {
                        descText += `\n🔍 **Patrones:** \`${analysis.detectedPatterns.join(' • ')}\``;
                    }
                    if (analysis.quality && analysis.quality.qualityNotes && analysis.quality.qualityNotes.length > 0) {
                        descText += `\n📝 **Revisión Narrativa:** ⚠️ \`${analysis.quality.qualityNotes.join(' • ')}\``;
                    }

                    const finalAuditEmbed = new EmbedBuilder()
                        .setColor(embedColor)
                        .setAuthor({ name: `AUDITORÍA DE WHITELIST • ${serverName}`, iconURL })
                        .setDescription(descText);

                    if (sentAuditMsg) {
                        await sentAuditMsg.edit({ embeds: [finalAuditEmbed] }).catch(() => {});
                    }

                    if (reviewMessageId && sentAuditMsg) {
                        const auditInfo = {
                            text: textToAudit,
                            aiScore: analysis.aiScore,
                            auditMessageId: sentAuditMsg.id,
                            channelId: channel.id,
                            timestamp: Date.now()
                        };
                        pendingAuditsMap.set(applicantMention, auditInfo);
                        pendingAuditsMap.set(reviewMessageId, auditInfo);
                    }
                    return sentAuditMsg ? sentAuditMsg.id : null;
                } catch (auditErr) {
                    console.error('⚠️ [WHITELIST SYS ANTI-IA ERROR]:', auditErr.message);
                    return null;
                }
            }
        });
    } catch (wlSysErr) {
        console.error('⚠️ [WHITELIST SYS ERROR]:', wlSysErr.message);
    }

    // Sistema independiente de Asistente Informativo Interactivo por DM
    try {
        const initDmAssistant = require('./dmAssistant');
        initDmAssistant(client);
    } catch (dmErr) {
        console.error('⚠️ [DM ASSISTANT ERROR]:', dmErr.message);
    }

    // Sistema independiente de Centro de Control Interactivo txAdmin + IA (carpeta txAdmin/)
    try {
        const initTxAdmin = require('./txAdmin');
        initTxAdmin(client, app);
    } catch (txErr) {
        console.error('⚠️ [TXADMIN MODULE ERROR]:', txErr.message);
    }

    // Inicializar Gestor Multi-Servidor (aisla configuración, logo y banners por guildId sin afectar a Vallecas RP)
    guildManager.initGuildManager({
        client,
        getPrimaryConfig: () => botConfig,
        updatePrimaryConfig: (k, v) => updateConfig(k, v)
    });
    await guildManager.syncGuildProfilesFromMongo().catch(() => {});
    client.once('ready', async () => {
        guildManager.detectPrimaryGuildId();
        await guildManager.ensurePrimaryGuildProfileInMongo().catch(() => {});
        await syncSecondaryGuildsFromMongo().catch(() => {});
        await syncAllGuildPlantillasFromMongo().catch(() => {});

        // Auto-sincronizar Staffs valorables desde el rol principal (EQUIPO DEL STAFF) en todos los servidores al arrancar
        for (const guild of client.guilds.cache.values()) {
            await syncStaffListFromRole(guild, true).catch(() => {});
        }

        // Actualizar automáticamente el título en todas las bienvenidas anteriores del canal (conservando todos sus datos)
        setTimeout(() => { syncExistingWelcomeMessages().catch(() => {}); }, 6000);
    });

    // Auto-sincronización en tiempo real: cuando alguien recibe o pierde el rol principal de Staff (EQUIPO DEL STAFF)
    client.on('guildMemberUpdate', async (oldMember, newMember) => {
        try {
            if (!newMember?.guild || newMember.user?.bot) return;
            const staffRoleId = resolveMainStaffRoleId(newMember.guild);
            if (!staffRoleId) return;
            const hadRole = oldMember.roles?.cache?.has(staffRoleId);
            const hasRole = newMember.roles?.cache?.has(staffRoleId);
            if (hadRole !== hasRole) {
                await syncStaffListFromRole(newMember.guild, true).catch(() => {});
            }
        } catch (e) { }
    });

    // Auto-sincronización en tiempo real: cuando un Staff sale o es expulsado del servidor
    client.on('guildMemberRemove', async (member) => {
        try {
            if (!member?.guild || member.user?.bot) return;
            const staffRoleId = resolveMainStaffRoleId(member.guild);
            const data = getStaffRatingsData(member.guild.id);
            const wasInList = (data.staffList || []).includes(member.id);
            const hadRole = staffRoleId && member.roles?.cache?.has(staffRoleId);
            if (wasInList || hadRole) {
                await syncStaffListFromRole(member.guild, true).catch(() => {});
            }
        } catch (e) { }
    });

    // Sistema independiente de Web Dashboard Prémium (OAuth2 + Selector de Servidores + Configuración en Vivo)
    try {
        const initDashboardServer = require('./dashboardServer');
        initDashboardServer(app, client, {
            getBotConfig: () => botConfig,
            updateBotConfig: (k, v, gid) => updateConfig(k, v, gid),
            publishPanel: async (panelType, channel) => {
                const gId = channel.guild?.id;

                if (panelType === 'streamers') {
                    const files = guildManager.resolveGuildVisuals(gId, 'directos').files;
                    await channel.send({ embeds: [buildStreamPanelEmbed(gId)], components: [buildStreamPanelRow()], files });
                    return `Panel de Directos publicado en #${channel.name}`;
                }
                if (panelType === 'eventos') {
                    const files = guildManager.resolveGuildVisuals(gId, 'eventos').files;
                    await channel.send({ embeds: [buildEventosPanelEmbed(gId)], components: [buildEventosPanelRow()], files });
                    return `Panel de Eventos publicado en #${channel.name}`;
                }
                if (panelType === 'valoraciones') {
                    const files = guildManager.resolveGuildVisuals(gId, 'valoraciones').files;
                    await channel.send({ embeds: [buildStaffRatingPanelEmbed(gId)], components: [buildStaffRatingPanelRow()], files });
                    return `Panel de Valoraciones publicado en #${channel.name}`;
                }
                if (panelType === 'sanciones') {
                    const files = guildManager.resolveGuildVisuals(gId, 'sanciones').files;
                    await channel.send({ embeds: [buildSancionesPanelEmbed(gId)], components: [buildSancionesPanelRow()], files });
                    return `Panel de Sanciones publicado en #${channel.name}`;
                }
                if (panelType === 'plantillas') {
                    const files = guildManager.resolveGuildVisuals(gId, 'plantillas').files;
                    await channel.send({ embeds: [buildPlantillasPanelEmbed(gId)], components: [buildPlantillasPanelRow()], files });
                    return `Panel de Plantillas publicado en #${channel.name}`;
                }
                if (panelType === 'consultas') {
                    const v = guildManager.resolveGuildVisuals(gId, 'consultas');
                    const embed = new EmbedBuilder()
                        .setColor(v.color)
                        .setAuthor({ name: `CONSULTAS DE LA NORMATIVA | ${v.name}`, iconURL: v.logoUrl })
                        .setThumbnail(v.logoUrl)
                        .setTitle('📚 ¿TIENES ALGUNA DUDA SOBRE LA NORMATIVA?')
                        .setDescription(
                            `¡Bienvenido al canal oficial de **Consultas Inteligentes** de **${v.name}**!\n\n` +
                            `💬 **¿Cómo funciona?**\n` +
                            `> • Simplemente **escribe tu duda directamente en este canal** hablando de forma normal *(sin comandos)*.\n` +
                            `> • Nuestra Inteligencia Artificial revisará al instante la **Normativa General**, la **Normativa de Ilegales** y todas las actualizaciones del servidor para darte una respuesta exacta.\n\n` +
                            `⚡ **Consejos rápidos:**\n` +
                            `> • Puedes preguntar por siglas RP (\`RK\`, \`MG\`, \`PG\`, \`PK\`, \`CK\`, \`VDM\`...), atracos, bandas, zonas seguras o sanciones.\n` +
                            `> • Tu pregunta y la respuesta se limpiarán automáticamente a los **90 segundos** *(o al pulsar el botón 🗑️ Cerrar / Borrar)* para mantener el canal siempre impecable.`
                        )
                        .setFooter({ text: `${v.name} • Sistema Inteligente de Normativa 24/7`, iconURL: v.logoUrl })
                        .setTimestamp();
                    if (v.bannerUrl) embed.setImage(v.bannerUrl);
                    await channel.send({ embeds: [embed], files: v.files });
                    return `Panel de Consultas publicado en #${channel.name}`;
                }
                return `Panel "${panelType}" listo para #${channel.name}`;
            }
        });
    } catch (webErr) {
        console.error('⚠️ [DASHBOARD WEB ERROR]:', webErr.message);
    }
}

startBot();


