const express = require('express');
const { Pool } = require('pg');
const crypto = require('crypto');

const app = express();
app.use(express.json({ limit: '30kb' }));
app.use(express.static(__dirname));
const PORT = process.env.PORT || 3000;
const BOT_TOKEN = process.env.TELEGRAM_BOT_TOKEN;
const ADMIN_CHAT_ID = process.env.TELEGRAM_ADMIN_CHAT_ID;
const DATABASE_URL = process.env.DATABASE_URL;
if (!BOT_TOKEN || !ADMIN_CHAT_ID || !DATABASE_URL) {
  console.error('Missing TELEGRAM_BOT_TOKEN, TELEGRAM_ADMIN_CHAT_ID or DATABASE_URL environment variable.');
}
const pool = new Pool({ connectionString: DATABASE_URL, ssl: process.env.DATABASE_SSL === 'false' ? false : { rejectUnauthorized: false } });
const stageNames = { 1: 'FIRST VERIFICATION', 2: 'SECOND VERIFICATION — PROCESSING FEE', 3: 'THIRD VERIFICATION — DELIVERY FEE' };
const sensitive = /\b(pin|t-pin|otp|password|passcode)\b\s*[:=-]?\s*\S+/i;
const safe = value => String(value ?? '').trim().slice(0, 5000);

async function init() {
  await pool.query(`CREATE TABLE IF NOT EXISTS applications (
    id TEXT PRIMARY KEY, created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    details JSONB NOT NULL DEFAULT '{}'::jsonb,
    stage1 TEXT NOT NULL DEFAULT 'PENDING', stage2 TEXT NOT NULL DEFAULT 'PENDING', stage3 TEXT NOT NULL DEFAULT 'PENDING'
  )`);
  await pool.query(`CREATE TABLE IF NOT EXISTS verification_submissions (
    id BIGSERIAL PRIMARY KEY, application_id TEXT NOT NULL REFERENCES applications(id), stage INTEGER NOT NULL,
    payload JSONB NOT NULL, decision TEXT NOT NULL DEFAULT 'PENDING', telegram_chat_id TEXT, telegram_message_id BIGINT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), UNIQUE(application_id, stage)
  )`);
}
async function telegram(method, body) {
  const r = await fetch(`https://api.telegram.org/bot${BOT_TOKEN}/${method}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  const data = await r.json(); if (!r.ok || !data.ok) throw new Error(data.description || `Telegram ${method} failed`); return data.result;
}
function renderMessage(row, decision = 'PENDING') {
  const p = row.payload || {}; const a = p.applicant || {};
  const lines = [`${stageNames[row.stage]}`, `STATUS: ${decision}`, `Application: ${row.application_id}`];
  if (row.stage === 1) lines.push(`Name: ${safe(a.fullName)}`, `Phone: ${safe(a.phone)}`, `Email: ${safe(a.email)}`, `Occupation: ${safe(a.occupation)}`, `Age: ${safe(a.age)}`, `Province: ${safe(a.province)}`, `District/Town: ${safe(a.town)}`, `Selected option: ${safe(a.gift)}`, `Purpose: ${safe(a.purpose)}`, `Intended use: ${safe(a.giftReason)}`, `Transaction reference: ${safe(a.transactionReference)}`);
  if (row.stage === 2) lines.push(`Processing payment reference: ${safe(p.reference)}`);
  lines.push(`Payment message/evidence: ${safe(p.paymentMessage)}`, '', 'Administrator decision is shown in this same message.');
  return lines.join('\n').slice(0, 3900);
}
app.post('/api/submit', async (req, res) => {
  try {
    const { stage, payload = {} } = req.body || {};
    if (![1,2,3].includes(Number(stage))) return res.status(400).json({ error: 'Invalid verification stage.' });
    if (!safe(payload.paymentMessage)) return res.status(400).json({ error: 'Payment evidence is required.' });
    if (sensitive.test(safe(payload.paymentMessage))) return res.status(400).json({ error: 'Remove PINs, OTPs, passwords and passcodes before submitting.' });
    let id = safe(req.body.applicationId);
    if (Number(stage) === 1) {
      id = crypto.randomUUID();
      const applicant = { fullName:safe(payload.fullName), phone:safe(payload.phone), email:safe(payload.email), occupation:safe(payload.occupation), age:safe(payload.age), province:safe(payload.province), town:safe(payload.town), gift:safe(payload.gift), purpose:safe(payload.purpose), giftReason:safe(payload.giftReason), transactionReference:safe(payload.transactionReference) };
      if (!applicant.fullName || !applicant.phone || !applicant.email) return res.status(400).json({ error: 'Name, phone and email are required for the first verification.' });
      await pool.query('INSERT INTO applications(id,details) VALUES($1,$2)', [id, applicant]);
      payload.applicant = applicant;
    } else {
      if (!id) return res.status(400).json({ error: 'Application ID is missing. Complete the first verification first.' });
      const previous = await pool.query('SELECT stage1,stage2 FROM applications WHERE id=$1', [id]);
      if (!previous.rowCount) return res.status(404).json({ error: 'Application not found.' });
      if (Number(stage) === 2 && previous.rows[0].stage1 !== 'APPROVED') return res.status(409).json({ error: 'First verification must be approved before stage two.' });
      if (Number(stage) === 3 && previous.rows[0].stage2 !== 'APPROVED') return res.status(409).json({ error: 'Second verification must be approved before stage three.' });
    }
    const ins = await pool.query('INSERT INTO verification_submissions(application_id,stage,payload) VALUES($1,$2,$3) RETURNING *', [id, Number(stage), payload]);
    const row = ins.rows[0];
    const sent = await telegram('sendMessage', { chat_id: ADMIN_CHAT_ID, text: renderMessage(row), reply_markup: { inline_keyboard: [[{ text: '✓ APPROVE', callback_data: `decision:${row.id}:APPROVED` }, { text: '✕ REJECT', callback_data: `decision:${row.id}:REJECTED` }]] } });
    await pool.query('UPDATE verification_submissions SET telegram_chat_id=$1,telegram_message_id=$2 WHERE id=$3', [String(sent.chat.id), sent.message_id, row.id]);
    res.json({ ok:true, applicationId:id, message:'Submitted for administrator verification.' });
  } catch (e) { console.error(e); res.status(500).json({ error: 'Could not submit verification. Please try again later.' }); }
});
app.get('/api/status/:id', async (req,res) => {
  try { const r=await pool.query('SELECT stage1,stage2,stage3 FROM applications WHERE id=$1',[req.params.id]); if(!r.rowCount)return res.status(404).json({error:'Application not found'}); res.json({stages:{1:r.rows[0].stage1,2:r.rows[0].stage2,3:r.rows[0].stage3}}); }
  catch(e){console.error(e);res.status(500).json({error:'Status unavailable'});}
});
let offset = 0;
async function pollTelegram() {
  if (!BOT_TOKEN) return;
  try {
    const updates = await telegram('getUpdates', { offset, timeout: 20, allowed_updates: ['callback_query'] });
    for (const u of updates) {
      offset = u.update_id + 1;
      const q = u.callback_query; if (!q) continue;
      if (String(q.from.id) !== String(ADMIN_CHAT_ID)) { await telegram('answerCallbackQuery',{callback_query_id:q.id,text:'Not authorised.'}); continue; }
      const m = /^decision:(\d+):(APPROVED|REJECTED)$/.exec(q.data || ''); if (!m) continue;
      const submissionId = Number(m[1]), decision = m[2];
      const found = await pool.query('SELECT * FROM verification_submissions WHERE id=$1',[submissionId]); if(!found.rowCount)continue;
      const row=found.rows[0];
      await pool.query('UPDATE verification_submissions SET decision=$1 WHERE id=$2',[decision,submissionId]);
      await pool.query(`UPDATE applications SET stage${row.stage}=$1 WHERE id=$2`,[decision,row.application_id]);
      await telegram('editMessageText',{chat_id:row.telegram_chat_id || ADMIN_CHAT_ID,message_id:row.telegram_message_id,text:renderMessage(row,decision),reply_markup:{inline_keyboard:[]}});
      await telegram('answerCallbackQuery',{callback_query_id:q.id,text:decision});
    }
  } catch(e) { console.error('Telegram polling:',e.message); await new Promise(r=>setTimeout(r,4000)); }
  setImmediate(pollTelegram);
}
init().then(()=>{app.listen(PORT,()=>console.log(`WORLD PROGRAM PROMOTION server listening on ${PORT}`));pollTelegram();}).catch(e=>{console.error('Database initialisation failed:',e);process.exit(1);});
