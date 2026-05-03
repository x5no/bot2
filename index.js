require('dotenv').config();
const {
  Client,
  GatewayIntentBits,
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  ModalBuilder,
  TextInputBuilder,
  TextInputStyle,
  SlashCommandBuilder,
  REST,
  Routes,
  PermissionFlagsBits,
  EmbedBuilder,
  StringSelectMenuBuilder
} = require('discord.js');

const fs = require('fs');

const client = new Client({ intents: [GatewayIntentBits.Guilds] });

const dbFile = './db.json';

// ─── BROWSE SESSIONS ───────────────────────────────────────────────────────────
// Each session holds a shuffled pool + current position so no skin repeats.
const sessions = new Map();

function shuffle(array) {
  for (let i = array.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [array[i], array[j]] = [array[j], array[i]];
  }
  return array;
}

function buildPool(guildId, isGlobal) {
  if (isGlobal) {
    const db = loadDB();
    const pool = [];
    for (const [gid, serverData] of Object.entries(db.servers)) {
      serverData.skins.forEach((s, i) => pool.push({ ...s, _guildId: gid, _index: i }));
    }
    return pool;
  }
  return getServerSkins(guildId).map((s, i) => ({ ...s, _guildId: guildId, _index: i }));
}

function createSession(guildId, gender, isGlobal) {
  let pool = buildPool(guildId, isGlobal);
  if (gender && gender !== 'all') pool = pool.filter(s => s.gender === gender);
  if (pool.length === 0) return null;
  const id = Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
  sessions.set(id, { shuffled: shuffle(pool), pos: 0, gender, isGlobal, guildId });
  setTimeout(() => sessions.delete(id), 15 * 60 * 1000); // 15-min TTL
  return id;
}

// ─── ALL SKINS LIST (paginated) ────────────────────────────────────────────────

const SKINS_PER_PAGE = 15;

function buildAllSkinsEmbed(skins, page) {
  const totalPages = Math.max(1, Math.ceil(skins.length / SKINS_PER_PAGE));
  const p = Math.max(0, Math.min(page, totalPages - 1));
  const start = p * SKINS_PER_PAGE;
  const slice = skins.slice(start, start + SKINS_PER_PAGE);

  const lines = slice.map((s, i) => {
    const id = start + i;
    const score = s.likes.length - s.dislikes.length;
    return `\`#${id}\` **${s.username}** • ${s.gender} • 👍 ${s.likes.length} 👎 ${s.dislikes.length} • Score \`${score}\` • <@${s.submittedBy}>`;
  });

  const embed = new EmbedBuilder()
    .setTitle(`📋 All Submitted Skins`)
    .setDescription(lines.join('\n'))
    .setColor(0x5865F2)
    .setFooter({ text: `Page ${p + 1} of ${totalPages} • ${skins.length} total skins • Use /admin to delete by ID` });

  const buttons = [];
  if (p > 0)
    buttons.push(new ButtonBuilder().setCustomId(`allskins_prev_${p}`).setLabel('⬅️ Prev').setStyle(ButtonStyle.Secondary));
  if (p < totalPages - 1)
    buttons.push(new ButtonBuilder().setCustomId(`allskins_next_${p}`).setLabel('➡️ Next').setStyle(ButtonStyle.Secondary));

  const row = buttons.length > 0 ? new ActionRowBuilder().addComponents(...buttons) : null;
  return { embed, row };
}

// ─── DB HELPERS ────────────────────────────────────────────────────────────────

function loadDB() {
  const raw = JSON.parse(fs.readFileSync(dbFile));
  if (!raw.servers) raw.servers = {};
  return raw;
}

function saveDB(data) {
  fs.writeFileSync(dbFile, JSON.stringify(data, null, 2));
}

function ensureServer(db, guildId) {
  if (!db.servers[guildId]) db.servers[guildId] = {};
  const s = db.servers[guildId];
  if (!s.skins) s.skins = [];
  if (!s.blacklist) s.blacklist = [];
  if (!('auditLogChannel' in s)) s.auditLogChannel = null;
  return s;
}

function getServerSkins(guildId) {
  const db = loadDB();
  return ensureServer(db, guildId).skins;
}

function saveServerSkins(guildId, skins) {
  const db = loadDB();
  ensureServer(db, guildId).skins = skins;
  saveDB(db);
}

function getBlacklist(guildId) {
  const db = loadDB();
  return ensureServer(db, guildId).blacklist;
}

function saveBlacklist(guildId, list) {
  const db = loadDB();
  ensureServer(db, guildId).blacklist = list;
  saveDB(db);
}

function getAuditLogChannel(guildId) {
  const db = loadDB();
  return ensureServer(db, guildId).auditLogChannel;
}

function setAuditLogChannelDB(guildId, channelId) {
  const db = loadDB();
  ensureServer(db, guildId).auditLogChannel = channelId;
  saveDB(db);
}

async function sendAuditLog(guild, embed) {
  try {
    const channelId = getAuditLogChannel(guild.id);
    if (!channelId) return;
    const channel = await guild.channels.fetch(channelId).catch(() => null);
    if (!channel || !channel.isTextBased()) return;
    await channel.send({ embeds: [embed] });
  } catch (e) {
    console.error('[auditLog]', e?.message || e);
  }
}

// ─── COMMANDS ──────────────────────────────────────────────────────────────────

const commands = [
  new SlashCommandBuilder()
    .setName('panel')
    .setDescription('Send the skin system panel')
    .setDefaultMemberPermissions(PermissionFlagsBits.Administrator),

  new SlashCommandBuilder()
    .setName('global')
    .setDescription('Browse skins from all servers'),

  new SlashCommandBuilder()
    .setName('admin')
    .setDescription('Open the admin panel')
    .setDefaultMemberPermissions(PermissionFlagsBits.Administrator),
];

const rest = new REST({ version: '10' }).setToken(process.env.TOKEN);
(async () => {
  await rest.put(Routes.applicationCommands(process.env.CLIENT_ID), { body: commands });
})();

client.once('ready', () => console.log(`Logged in as ${client.user.tag}`));

// ─── ROBLOX API ────────────────────────────────────────────────────────────────

async function getRobloxData(username) {
  try {
    const res = await fetch('https://users.roblox.com/v1/usernames/users', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ usernames: [username] })
    });
    const data = await res.json();
    const user = data.data[0];
    if (!user) return null;
    const userId = user.id;
    const stamp = `${new Date().getFullYear()}${new Date().getMonth() + 1}${new Date().getDate()}`;
    const avatarRes = await fetch(
      `https://thumbnails.roblox.com/v1/users/avatar-headshot?userIds=${userId}&size=420x420&format=Png&cacheBust=${stamp}`
    );
    const avatarData = await avatarRes.json();
    return {
      userId,
      avatar: avatarData.data[0]?.imageUrl || null,
      profile: `https://www.roblox.com/users/${userId}/profile`
    };
  } catch { return null; }
}

// ─── SEND SKIN (session-based) ─────────────────────────────────────────────────

async function sendSkin(interaction, sessionId, pos) {
  const session = sessions.get(sessionId);
  if (!session) {
    return interaction.update({
      content: '⌛ Session expired — please browse again.',
      embeds: [], components: []
    });
  }

  const total = session.shuffled.length;
  const p = Math.max(0, Math.min(pos, total - 1));
  session.pos = p;

  const skin = session.shuffled[p];

  const embed = new EmbedBuilder()
    .setTitle(skin.username)
    .setDescription(skin.desc)
    .addFields(
      { name: 'Gender', value: skin.gender, inline: true },
      { name: '👍 Likes', value: String(skin.likes.length), inline: true },
      { name: '👎 Dislikes', value: String(skin.dislikes.length), inline: true },
      { name: 'Submitted By', value: `<@${skin.submittedBy}>`, inline: true },
      { name: '🗑 Admin ID', value: `\`${skin._index}\``, inline: true }
    )
    .setThumbnail(skin.avatar)
    .setColor(0x5865F2)
    .setFooter({
      text: `Skin ${p + 1} of ${total}${session.isGlobal ? ` • Server ${skin._guildId}` : ''}`
    });

  const row1 = new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setCustomId(`nav_prev_${sessionId}`)
      .setLabel('⬅️')
      .setStyle(ButtonStyle.Secondary)
      .setDisabled(p === 0),
    new ButtonBuilder()
      .setCustomId(`nav_next_${sessionId}`)
      .setLabel('➡️')
      .setStyle(ButtonStyle.Secondary)
      .setDisabled(p === total - 1),
    new ButtonBuilder().setCustomId(`slike_${sessionId}`).setLabel('👍').setStyle(ButtonStyle.Success),
    new ButtonBuilder().setCustomId(`sdislike_${sessionId}`).setLabel('👎').setStyle(ButtonStyle.Danger),
    new ButtonBuilder().setCustomId(`scopy_${sessionId}`).setLabel('📋').setStyle(ButtonStyle.Primary)
  );

  const row2 = new ActionRowBuilder().addComponents(
    new ButtonBuilder().setCustomId(`srefresh_${sessionId}`).setLabel('🔄').setStyle(ButtonStyle.Secondary),
    new ButtonBuilder().setLabel('🔗 Profile').setStyle(ButtonStyle.Link).setURL(skin.profile)
  );

  return interaction.update({ embeds: [embed], components: [row1, row2] });
}

// ─── INTERACTIONS ──────────────────────────────────────────────────────────────

client.on('interactionCreate', async interaction => {
  const guildId = interaction.guildId;

  // ── SLASH COMMANDS ──────────────────────────────────────────────────────────

  if (interaction.isChatInputCommand()) {

    if (interaction.commandName === 'panel') {
      const embed = new EmbedBuilder()
        .setTitle('📦 Roblox Skin System')
        .setDescription('Browse and rate community-submitted Roblox skins, or submit your own!')
        .addFields(
          {
            name: '📤 Submit a Skin',
            value: 'Click **Submit** and fill in the form:\n• **Roblox Username** — your exact Roblox username\n• **Gender** — Male, Female, or Other\n• **Description** — a short description of your skin/outfit'
          },
          {
            name: '🔍 Browse Skins',
            value: 'Click **Browse** to filter by category and navigate through skins with the ⬅️ ➡️ arrows. You can 👍 like, 👎 dislike, 📋 copy the username, or 🔄 refresh the avatar.'
          },
          {
            name: '⚠️ Rules',
            value: '• One submission per Roblox account\n• Username must be a valid Roblox account\n• No inappropriate descriptions'
          }
        )
        .setColor(0x5865F2)
        .setFooter({ text: 'Use /admin to manage skins • Skin ID shown on each card' });

      const row = new ActionRowBuilder().addComponents(
        new ButtonBuilder().setCustomId('submit').setLabel('📤 Submit').setStyle(ButtonStyle.Primary),
        new ButtonBuilder().setCustomId('browse').setLabel('🔍 Browse').setStyle(ButtonStyle.Secondary),
        new ButtonBuilder().setCustomId('my_skin').setLabel('📋 All Skins').setStyle(ButtonStyle.Secondary)
      );

      return interaction.reply({ embeds: [embed], components: [row] });
    }

    if (interaction.commandName === 'global') {
      const db = loadDB();
      const total = Object.values(db.servers).reduce((n, s) => n + s.skins.length, 0);

      const embed = new EmbedBuilder()
        .setTitle('🌐 Global Skin Browser')
        .setDescription('Browse Roblox skins submitted from **all servers**!')
        .addFields(
          { name: '📊 Total Skins', value: String(total), inline: true },
          { name: 'How it works', value: 'Click **Browse All** to explore skins from every server. Use ⬅️ ➡️ to navigate through a shuffled list with no repeats.' }
        )
        .setColor(0x57F287);

      const row = new ActionRowBuilder().addComponents(
        new ButtonBuilder().setCustomId('gbrowse').setLabel('🌐 Browse All').setStyle(ButtonStyle.Primary),
        new ButtonBuilder().setCustomId('gtop10').setLabel('🏆 Top 10').setStyle(ButtonStyle.Success)
      );

      return interaction.reply({ embeds: [embed], components: [row] });
    }

    if (interaction.commandName === 'admin') {
      const skins = getServerSkins(guildId);
      const blacklist = getBlacklist(guildId);
      const auditChannelId = getAuditLogChannel(guildId);

      const embed = new EmbedBuilder()
        .setTitle('🛠️ Admin Panel')
        .setDescription('Manage skins, blacklists, and audit logging for this server.')
        .addFields(
          { name: '📊 Stats', value: `Skins: **${skins.length}** • Blacklisted users: **${blacklist.length}**`, inline: false },
          { name: '📋 Audit Log Channel', value: auditChannelId ? `<#${auditChannelId}>` : 'Not set — use **Set Log** to configure', inline: false },
          { name: '🗑 Delete', value: 'Remove a specific skin by ID.' },
          { name: '🧹 Clear All', value: 'Remove every skin from this server.' },
          { name: '🚫 Blacklist', value: 'Block a user from submitting skins.' },
          { name: '✅ Unblacklist', value: "Restore a user's ability to submit." },
          { name: '📋 Set Log', value: 'Set the channel that receives audit log events.' }
        )
        .setColor(0xED4245)
        .setFooter({ text: 'Skin deletions and blacklist changes are logged to the audit channel.' });

      const row = new ActionRowBuilder().addComponents(
        new ButtonBuilder().setCustomId('admin_delete').setLabel('🗑 Delete').setStyle(ButtonStyle.Danger),
        new ButtonBuilder().setCustomId('admin_clear').setLabel('🧹 Clear All').setStyle(ButtonStyle.Danger),
        new ButtonBuilder().setCustomId('admin_blacklist').setLabel('🚫 Blacklist').setStyle(ButtonStyle.Secondary),
        new ButtonBuilder().setCustomId('admin_unblacklist').setLabel('✅ Unblacklist').setStyle(ButtonStyle.Secondary),
        new ButtonBuilder().setCustomId('admin_setlog').setLabel('📋 Set Log').setStyle(ButtonStyle.Primary)
      );

      return interaction.reply({ embeds: [embed], components: [row], ephemeral: true });
    }
  }

  // ── BUTTONS ─────────────────────────────────────────────────────────────────

  if (interaction.isButton()) {

    // Submit skin modal
    if (interaction.customId === 'submit') {
      const modal = new ModalBuilder().setCustomId('submitSkin').setTitle('Submit Skin');
      modal.addComponents(
        new ActionRowBuilder().addComponents(
          new TextInputBuilder().setCustomId('username').setLabel('Roblox Username').setStyle(TextInputStyle.Short)
        ),
        new ActionRowBuilder().addComponents(
          new TextInputBuilder().setCustomId('gender').setLabel('Male / Female / Other').setStyle(TextInputStyle.Short)
        ),
        new ActionRowBuilder().addComponents(
          new TextInputBuilder().setCustomId('desc').setLabel('Description').setStyle(TextInputStyle.Paragraph)
        )
      );
      return interaction.showModal(modal);
    }

    // Browse server skins — show category dropdown
    if (interaction.customId === 'browse') {
      const menu = new StringSelectMenuBuilder()
        .setCustomId('filter_menu')
        .setPlaceholder('Choose category')
        .addOptions([
          { label: 'All', value: 'all', emoji: '🎲' },
          { label: 'Male', value: 'male', emoji: '♂️' },
          { label: 'Female', value: 'female', emoji: '♀️' },
          { label: 'Other', value: 'other', emoji: '✨' }
        ]);
      return interaction.reply({
        content: '🔍 Select a category',
        components: [new ActionRowBuilder().addComponents(menu)],
        ephemeral: true
      });
    }

    // All Skins — paginated list of every submission in this server
    if (interaction.customId === 'my_skin') {
      const skins = getServerSkins(guildId);
      if (skins.length === 0)
        return interaction.reply({ content: 'No skins have been submitted in this server yet.', ephemeral: true });
      const { embed, row } = buildAllSkinsEmbed(skins, 0);
      return interaction.reply({ embeds: [embed], components: row ? [row] : [], ephemeral: true });
    }

    // All Skins — page navigation
    if (interaction.customId.startsWith('allskins_prev_') || interaction.customId.startsWith('allskins_next_')) {
      const parts = interaction.customId.split('_');
      const dir = parts[1];
      const currentPage = parseInt(parts[2]);
      const newPage = dir === 'prev' ? currentPage - 1 : currentPage + 1;
      const skins = getServerSkins(guildId);
      const { embed, row } = buildAllSkinsEmbed(skins, newPage);
      return interaction.update({ embeds: [embed], components: row ? [row] : [] });
    }

    // Delete own skin
    if (interaction.customId.startsWith('delete_my_skin_')) {
      const index = parseInt(interaction.customId.split('_')[3]);
      const skins = getServerSkins(guildId);
      const skin = skins[index];

      if (!skin)
        return interaction.reply({ content: '❌ Skin not found — it may have already been deleted.', ephemeral: true });
      if (skin.submittedBy !== interaction.user.id)
        return interaction.reply({ content: "❌ That isn't your skin.", ephemeral: true });

      const deletedName = skin.username;
      skins.splice(index, 1);
      saveServerSkins(guildId, skins);

      return interaction.update({
        embeds: [new EmbedBuilder()
          .setTitle('✅ Skin Deleted')
          .setDescription(`Your skin **${deletedName}** has been removed from this server.`)
          .setColor(0x57F287)],
        components: []
      });
    }

    // Browse global skins — show category dropdown
    if (interaction.customId === 'gbrowse') {
      const menu = new StringSelectMenuBuilder()
        .setCustomId('gfilter_menu')
        .setPlaceholder('Choose category')
        .addOptions([
          { label: 'All', value: 'all', emoji: '🎲' },
          { label: 'Male', value: 'male', emoji: '♂️' },
          { label: 'Female', value: 'female', emoji: '♀️' },
          { label: 'Other', value: 'other', emoji: '✨' }
        ]);
      return interaction.reply({
        content: '🌐 Select a category to browse globally',
        components: [new ActionRowBuilder().addComponents(menu)],
        ephemeral: true
      });
    }

    // Global Top 10
    if (interaction.customId === 'gtop10') {
      const db = loadDB();
      const all = [];
      for (const serverData of Object.values(db.servers)) {
        all.push(...serverData.skins);
      }

      const top = [...all]
        .sort((a, b) => (b.likes.length - b.dislikes.length) - (a.likes.length - a.dislikes.length))
        .slice(0, 10);

      if (top.length === 0)
        return interaction.reply({ content: 'No skins submitted yet across any server.', ephemeral: true });

      const medals = ['🥇', '🥈', '🥉'];
      const embed = new EmbedBuilder()
        .setTitle('🏆 Top 10 Skins — Global')
        .setColor(0xFFD700)
        .setDescription(
          top.map((s, i) => {
            const score = s.likes.length - s.dislikes.length;
            const prefix = medals[i] || `**${i + 1}.**`;
            return `${prefix} **${s.username}** — 👍 ${s.likes.length} | 👎 ${s.dislikes.length} | Score: \`${score}\``;
          }).join('\n')
        );

      return interaction.reply({ embeds: [embed], ephemeral: true });
    }

    // Admin: delete by ID modal
    if (interaction.customId === 'admin_delete') {
      const modal = new ModalBuilder().setCustomId('modal_deleteById').setTitle('Delete Skin by ID');
      modal.addComponents(
        new ActionRowBuilder().addComponents(
          new TextInputBuilder()
            .setCustomId('skin_id')
            .setLabel('Skin ID')
            .setPlaceholder('Enter the ID shown on the skin card')
            .setStyle(TextInputStyle.Short)
        )
      );
      return interaction.showModal(modal);
    }

    // Admin: clear all confirmation
    if (interaction.customId === 'admin_clear') {
      const embed = new EmbedBuilder()
        .setTitle('⚠️ Confirm Clear All')
        .setDescription("Are you sure you want to delete **all skins** from this server? This **cannot** be undone.")
        .setColor(0xFEE75C);
      const row = new ActionRowBuilder().addComponents(
        new ButtonBuilder().setCustomId('admin_clear_confirm').setLabel('✅ Yes, Clear All').setStyle(ButtonStyle.Danger),
        new ButtonBuilder().setCustomId('admin_clear_cancel').setLabel('❌ Cancel').setStyle(ButtonStyle.Secondary)
      );
      return interaction.reply({ embeds: [embed], components: [row], ephemeral: true });
    }

    if (interaction.customId === 'admin_clear_confirm') {
      const oldSkins = getServerSkins(guildId);
      const count = oldSkins.length;
      saveServerSkins(guildId, []);
      await interaction.update({
        embeds: [new EmbedBuilder()
          .setTitle('✅ Cleared')
          .setDescription(`All **${count}** skins for this server have been deleted.`)
          .setColor(0x57F287)],
        components: []
      });
      sendAuditLog(interaction.guild, new EmbedBuilder()
        .setTitle('🧹 All Skins Cleared')
        .setDescription(`**${count}** skin${count !== 1 ? 's' : ''} were removed from the database.`)
        .addFields({ name: 'Cleared By', value: `<@${interaction.user.id}>` })
        .setColor(0xFEE75C)
        .setTimestamp()
      );
      return;
    }

    if (interaction.customId === 'admin_clear_cancel') {
      return interaction.update({
        embeds: [new EmbedBuilder()
          .setTitle('❌ Cancelled')
          .setDescription('No skins were deleted.')
          .setColor(0x5865F2)],
        components: []
      });
    }

    // Admin: blacklist user modal
    if (interaction.customId === 'admin_blacklist') {
      const modal = new ModalBuilder().setCustomId('modal_blacklist').setTitle('Blacklist User');
      modal.addComponents(
        new ActionRowBuilder().addComponents(
          new TextInputBuilder()
            .setCustomId('user_id')
            .setLabel('User ID or @mention')
            .setPlaceholder('e.g. 123456789012345678')
            .setStyle(TextInputStyle.Short)
        )
      );
      return interaction.showModal(modal);
    }

    // Admin: unblacklist user modal
    if (interaction.customId === 'admin_unblacklist') {
      const modal = new ModalBuilder().setCustomId('modal_unblacklist').setTitle('Unblacklist User');
      modal.addComponents(
        new ActionRowBuilder().addComponents(
          new TextInputBuilder()
            .setCustomId('user_id')
            .setLabel('User ID or @mention')
            .setPlaceholder('e.g. 123456789012345678')
            .setStyle(TextInputStyle.Short)
        )
      );
      return interaction.showModal(modal);
    }

    // Admin: set audit log channel modal
    if (interaction.customId === 'admin_setlog') {
      const modal = new ModalBuilder().setCustomId('modal_setlog').setTitle('Set Audit Log Channel');
      modal.addComponents(
        new ActionRowBuilder().addComponents(
          new TextInputBuilder()
            .setCustomId('channel_id')
            .setLabel('Channel ID or #channel mention')
            .setPlaceholder('e.g. 123456789012345678')
            .setStyle(TextInputStyle.Short)
        )
      );
      return interaction.showModal(modal);
    }

    // ── SESSION NAVIGATION ─────────────────────────────────────────────────────

    if (interaction.customId.startsWith('nav_prev_')) {
      const sessionId = interaction.customId.slice('nav_prev_'.length);
      const session = sessions.get(sessionId);
      if (!session) return interaction.update({ content: '⌛ Session expired — please browse again.', embeds: [], components: [] });
      return sendSkin(interaction, sessionId, session.pos - 1);
    }

    if (interaction.customId.startsWith('nav_next_')) {
      const sessionId = interaction.customId.slice('nav_next_'.length);
      const session = sessions.get(sessionId);
      if (!session) return interaction.update({ content: '⌛ Session expired — please browse again.', embeds: [], components: [] });
      return sendSkin(interaction, sessionId, session.pos + 1);
    }

    // Like (session)
    if (interaction.customId.startsWith('slike_')) {
      const sessionId = interaction.customId.slice('slike_'.length);
      const session = sessions.get(sessionId);
      if (!session) return interaction.update({ content: '⌛ Session expired — please browse again.', embeds: [], components: [] });
      const cached = session.shuffled[session.pos];
      const skins = getServerSkins(cached._guildId);
      const skin = skins[cached._index];
      const userId = interaction.user.id;
      if (!skin) return;
      if (skin.submittedBy === userId)
        return interaction.reply({ content: "❌ You can't vote on your own skin.", ephemeral: true });
      skin.likes = skin.likes.filter(id => id !== userId);
      skin.dislikes = skin.dislikes.filter(id => id !== userId);
      skin.likes.push(userId);
      saveServerSkins(cached._guildId, skins);
      cached.likes = skin.likes;
      cached.dislikes = skin.dislikes;
      return sendSkin(interaction, sessionId, session.pos);
    }

    // Dislike (session)
    if (interaction.customId.startsWith('sdislike_')) {
      const sessionId = interaction.customId.slice('sdislike_'.length);
      const session = sessions.get(sessionId);
      if (!session) return interaction.update({ content: '⌛ Session expired — please browse again.', embeds: [], components: [] });
      const cached = session.shuffled[session.pos];
      const skins = getServerSkins(cached._guildId);
      const skin = skins[cached._index];
      const userId = interaction.user.id;
      if (!skin) return;
      if (skin.submittedBy === userId)
        return interaction.reply({ content: "❌ You can't vote on your own skin.", ephemeral: true });
      skin.likes = skin.likes.filter(id => id !== userId);
      skin.dislikes = skin.dislikes.filter(id => id !== userId);
      skin.dislikes.push(userId);
      saveServerSkins(cached._guildId, skins);
      cached.likes = skin.likes;
      cached.dislikes = skin.dislikes;
      return sendSkin(interaction, sessionId, session.pos);
    }

    // Copy username (session) — replies ephemerally without touching the skin card
    if (interaction.customId.startsWith('scopy_')) {
      const sessionId = interaction.customId.slice('scopy_'.length);
      const session = sessions.get(sessionId);
      if (!session) return interaction.reply({ content: '⌛ Session expired.', ephemeral: true });
      return interaction.reply({ content: `📋 \`${session.shuffled[session.pos].username}\``, ephemeral: true });
    }

    // Refresh avatar (session)
    if (interaction.customId.startsWith('srefresh_')) {
      const sessionId = interaction.customId.slice('srefresh_'.length);
      const session = sessions.get(sessionId);
      if (!session) return interaction.update({ content: '⌛ Session expired — please browse again.', embeds: [], components: [] });
      const cached = session.shuffled[session.pos];
      const roblox = await getRobloxData(cached.username);
      if (!roblox) return interaction.reply({ content: '❌ Failed to refresh avatar.', ephemeral: true });
      cached.avatar = roblox.avatar;
      cached.profile = roblox.profile;
      const skins = getServerSkins(cached._guildId);
      if (skins[cached._index]) {
        skins[cached._index].avatar = roblox.avatar;
        skins[cached._index].profile = roblox.profile;
        saveServerSkins(cached._guildId, skins);
      }
      return sendSkin(interaction, sessionId, session.pos);
    }
  }

  // ── DROPDOWNS ───────────────────────────────────────────────────────────────

  if (interaction.isStringSelectMenu()) {

    // Server browse
    if (interaction.customId === 'filter_menu') {
      const sessionId = createSession(guildId, interaction.values[0], false);
      if (!sessionId) return interaction.update({ content: 'No skins found for that category.', components: [] });
      return sendSkin(interaction, sessionId, 0);
    }

    // Global browse
    if (interaction.customId === 'gfilter_menu') {
      const sessionId = createSession(null, interaction.values[0], true);
      if (!sessionId) return interaction.update({ content: 'No skins found globally for that category.', components: [] });
      return sendSkin(interaction, sessionId, 0);
    }
  }

  // ── MODALS ──────────────────────────────────────────────────────────────────

  if (interaction.isModalSubmit()) {

    if (interaction.customId === 'submitSkin') {
      const blacklist = getBlacklist(guildId);
      if (blacklist.includes(interaction.user.id))
        return interaction.reply({ content: '❌ You have been blacklisted from submitting skins in this server.', ephemeral: true });

      const username = interaction.fields.getTextInputValue('username');
      let gender = interaction.fields.getTextInputValue('gender').toLowerCase();
      const desc = interaction.fields.getTextInputValue('desc');

      if (!['male', 'female', 'other'].includes(gender))
        return interaction.reply({ content: '❌ Gender must be Male, Female, or Other.', ephemeral: true });

      const roblox = await getRobloxData(username);
      if (!roblox)
        return interaction.reply({ content: '❌ Invalid Roblox username.', ephemeral: true });

      const skins = getServerSkins(guildId);
      if (skins.find(s => s.userId === roblox.userId))
        return interaction.reply({ content: '❌ That Roblox account has already been submitted.', ephemeral: true });

      skins.push({
        username, userId: roblox.userId, avatar: roblox.avatar,
        profile: roblox.profile, gender, desc,
        likes: [], dislikes: [], created: Date.now(),
        submittedBy: interaction.user.id
      });

      saveServerSkins(guildId, skins);
      await interaction.reply({ content: '✅ Skin submitted!', ephemeral: true });
      sendAuditLog(interaction.guild, new EmbedBuilder()
        .setTitle('📤 Skin Submitted')
        .setDescription(`**${username}** (${gender})`)
        .addFields(
          { name: 'Description', value: desc },
          { name: 'Submitted By', value: `<@${interaction.user.id}>` }
        )
        .setThumbnail(roblox.avatar)
        .setColor(0x57F287)
        .setTimestamp()
      );
      return;
    }

    if (interaction.customId === 'modal_deleteById') {
      const skinId = parseInt(interaction.fields.getTextInputValue('skin_id'));
      const skins = getServerSkins(guildId);

      if (isNaN(skinId) || skinId < 0 || !skins[skinId])
        return interaction.reply({ content: '❌ Invalid skin ID.', ephemeral: true });

      const deleted = skins[skinId];
      skins.splice(skinId, 1);
      saveServerSkins(guildId, skins);
      await interaction.reply({ content: `🗑 Deleted skin \`#${skinId}\` (**${deleted.username}**).`, ephemeral: true });
      sendAuditLog(interaction.guild, new EmbedBuilder()
        .setTitle('🗑 Skin Deleted')
        .setDescription(`Skin \`#${skinId}\` — **${deleted.username}** (${deleted.gender}) was deleted.`)
        .addFields(
          { name: 'Submitted By', value: `<@${deleted.submittedBy}>`, inline: true },
          { name: 'Deleted By', value: `<@${interaction.user.id}>`, inline: true }
        )
        .setThumbnail(deleted.avatar)
        .setColor(0xED4245)
        .setTimestamp()
      );
      return;
    }

    if (interaction.customId === 'modal_blacklist') {
      const raw = interaction.fields.getTextInputValue('user_id').trim();
      const userId = raw.replace(/[<@!>]/g, '');
      if (!/^\d{17,19}$/.test(userId))
        return interaction.reply({ content: '❌ Invalid user ID. Paste their Discord ID or @mention.', ephemeral: true });

      const list = getBlacklist(guildId);
      if (list.includes(userId))
        return interaction.reply({ content: `❌ <@${userId}> is already blacklisted.`, ephemeral: true });

      list.push(userId);
      saveBlacklist(guildId, list);
      await interaction.reply({ content: `🚫 <@${userId}> has been blacklisted from submitting skins.`, ephemeral: true });
      sendAuditLog(interaction.guild, new EmbedBuilder()
        .setTitle('🚫 User Blacklisted')
        .setDescription(`<@${userId}> can no longer submit skins in this server.`)
        .addFields({ name: 'Blacklisted By', value: `<@${interaction.user.id}>` })
        .setColor(0xED4245)
        .setTimestamp()
      );
      return;
    }

    if (interaction.customId === 'modal_unblacklist') {
      const raw = interaction.fields.getTextInputValue('user_id').trim();
      const userId = raw.replace(/[<@!>]/g, '');
      if (!/^\d{17,19}$/.test(userId))
        return interaction.reply({ content: '❌ Invalid user ID. Paste their Discord ID or @mention.', ephemeral: true });

      let list = getBlacklist(guildId);
      if (!list.includes(userId))
        return interaction.reply({ content: `❌ <@${userId}> is not blacklisted.`, ephemeral: true });

      list = list.filter(id => id !== userId);
      saveBlacklist(guildId, list);
      await interaction.reply({ content: `✅ <@${userId}> has been removed from the blacklist.`, ephemeral: true });
      sendAuditLog(interaction.guild, new EmbedBuilder()
        .setTitle('✅ User Unblacklisted')
        .setDescription(`<@${userId}> can submit skins again.`)
        .addFields({ name: 'Unblacklisted By', value: `<@${interaction.user.id}>` })
        .setColor(0x57F287)
        .setTimestamp()
      );
      return;
    }

    if (interaction.customId === 'modal_setlog') {
      const raw = interaction.fields.getTextInputValue('channel_id').trim();
      const channelId = raw.replace(/[<#>]/g, '');
      if (!/^\d{17,19}$/.test(channelId))
        return interaction.reply({ content: '❌ Invalid channel ID. Paste the channel ID or #mention.', ephemeral: true });

      const channel = await interaction.guild.channels.fetch(channelId).catch(() => null);
      if (!channel || !channel.isTextBased())
        return interaction.reply({ content: '❌ Channel not found or is not a text channel.', ephemeral: true });

      setAuditLogChannelDB(guildId, channelId);
      await interaction.reply({ content: `✅ Audit log channel set to <#${channelId}>. All future admin actions will be logged there.`, ephemeral: true });
      sendAuditLog(interaction.guild, new EmbedBuilder()
        .setTitle('📋 Audit Log Enabled')
        .setDescription(`This channel will now receive audit log events for the skin system.`)
        .addFields({ name: 'Set By', value: `<@${interaction.user.id}>` })
        .setColor(0x5865F2)
        .setTimestamp()
      );
      return;
    }
  }
});


// ─── ERROR HANDLING ────────────────────────────────────────────────────────────

client.on('error', err => console.error('[client error]', err?.message || err));
process.on('unhandledRejection', err => console.error('[unhandledRejection]', err?.message || err));

client.login(process.env.TOKEN);
