// Scheduled broadcasts: shared by broadcast.js (CRM API) and broadcast-run.js (every 5 minutes).
// Each run sends for up to ~18 seconds and saves progress, so a big send spans a couple of runs
// without ever sending the same email twice.
const S = require('./session');
const G = require('./gmail');

const b64u = buf => Buffer.from(buf).toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const hdr = s => /[^\x00-\x7F]/.test(s) ? '=?UTF-8?B?' + Buffer.from(s).toString('base64') + '?=' : s;
const validEmail = e => /^[^\s@<>()",;:]+@[^\s@<>()",;:]+\.[a-z]{2,}$/i.test(String(e || ''));
const wrap = s => s.replace(/(.{76})/g, '$1\r\n');

async function gmailSender() {
  if (!G.clientSecret()) return null;
  const sec = await G.getSecret();
  if (!sec || !sec.refresh_token) return null;
  const t = await G.tokenRequest({ refresh_token: sec.refresh_token, grant_type: 'refresh_token' });
  if (!t.ok) return null;
  const from = '"Noble\'s Martial Arts" <' + (sec.email || S.OWNER_EMAIL) + '>';
  return async (to, subject, text, html) => {
    if (!validEmail(to)) return false;
    const alt = 'nma_alt_' + Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
    const raw = ['From: ' + from, 'To: ' + to, 'Subject: ' + hdr(subject), 'Reply-To: ' + S.OWNER_EMAIL, 'MIME-Version: 1.0',
      'Content-Type: multipart/alternative; boundary="' + alt + '"', '',
      '--' + alt, 'Content-Type: text/plain; charset=UTF-8', 'Content-Transfer-Encoding: base64', '', wrap(Buffer.from(text || '').toString('base64')),
      '--' + alt, 'Content-Type: text/html; charset=UTF-8', 'Content-Transfer-Encoding: base64', '',
      wrap(Buffer.from('<!doctype html><html><head><meta charset="utf-8"></head><body>' + (html || '') + '</body></html>').toString('base64')),
      '--' + alt + '--', ''].join('\r\n');
    const r = await fetch('https://gmail.googleapis.com/gmail/v1/users/me/messages/send', {
      method: 'POST', headers: { Authorization: 'Bearer ' + t.data.access_token, 'Content-Type': 'application/json' },
      body: JSON.stringify({ raw: b64u(Buffer.from(raw)) }),
    });
    return r.ok;
  };
}

async function twilioSender() {
  let cfg = null;
  if (process.env.TWILIO_SID && process.env.TWILIO_TOKEN && process.env.TWILIO_FROM) cfg = { sid: process.env.TWILIO_SID, token: process.env.TWILIO_TOKEN, from: process.env.TWILIO_FROM };
  else {
    const res = await S.supa('GET', '/rest/v1/crm_data?id=eq.main&select=cfg:data->twilioConfig');
    const rows = res.ok ? await res.json() : [];
    cfg = (rows[0] && rows[0].cfg) || null;
  }
  if (!cfg || !cfg.sid || !cfg.token || !cfg.from) return null;
  return async (to, body) => {
    if (!/^\+\d{10,15}$/.test(String(to || ''))) return false;
    const r = await fetch('https://api.twilio.com/2010-04-01/Accounts/' + encodeURIComponent(cfg.sid) + '/Messages.json', {
      method: 'POST',
      headers: { Authorization: 'Basic ' + Buffer.from(cfg.sid + ':' + cfg.token).toString('base64'), 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ To: to, From: cfg.from, Body: String(body || '').slice(0, 1600) }).toString(),
    });
    return r.ok;
  };
}

async function patch(id, body, filter) {
  return S.supa('PATCH', '/rest/v1/scheduled_broadcasts?id=eq.' + id + (filter || ''), body, 'return=representation');
}

// Send whatever is due. Returns a short summary for the logs.
async function runDue(budgetMs) {
  const stop = Date.now() + (budgetMs || 18000);
  const nowIso = new Date().toISOString();
  const res = await S.supa('GET', '/rest/v1/scheduled_broadcasts?status=in.(scheduled,sending)&send_at=lte.' + encodeURIComponent(nowIso) + '&order=send_at.asc&select=id');
  const due = res.ok ? await res.json() : [];
  const out = [];
  for (const d of due) {
    if (Date.now() > stop) break;
    // Claim it (atomically) so overlapping runs never send twice.
    const lockIso = new Date(Date.now() + 90e3).toISOString();
    const c = await patch(d.id, { status: 'sending', lock_until: lockIso },
      '&status=in.(scheduled,sending)&or=(lock_until.is.null,lock_until.lt.' + encodeURIComponent(new Date().toISOString()) + ')');
    const row = c.ok ? (await c.json())[0] : null;
    if (!row) continue;
    const mail = row.emails.some(e => !e.done) ? await gmailSender() : null;
    const sms = row.texts.some(t => !t.done) ? await twilioSender() : null;
    if (row.emails.some(e => !e.done) && !mail) {
      await patch(row.id, { status: 'failed', lock_until: null, error: 'Gmail isn\'t connected for the CRM. Reconnect it on the Emails tab, then schedule again.' });
      out.push({ id: row.id, failed: 'gmail' }); continue;
    }
    let n = 0;
    for (const e of row.emails) {
      if (e.done || Date.now() > stop) continue;
      try { e.ok = await mail(e.to, row.subject, e.text, e.html); } catch (x) { e.ok = false; }
      e.done = true; n++;
      if (n % 5 === 0) await patch(row.id, { emails: row.emails, lock_until: new Date(Date.now() + 90e3).toISOString() });
    }
    for (const t of row.texts) {
      if (t.done || Date.now() > stop) continue;
      if (!sms) { t.done = true; t.ok = false; continue; }
      try { t.ok = await sms(t.to, t.body); } catch (x) { t.ok = false; }
      t.done = true; n++;
    }
    const finished = row.emails.every(e => e.done) && row.texts.every(t => t.done);
    await patch(row.id, Object.assign({ emails: row.emails, texts: row.texts, lock_until: null },
      finished ? { status: 'sent', sent_at: new Date().toISOString(), error: (row.texts.length && !sms) ? 'Texts weren\'t sent: Twilio isn\'t set up.' : null } : {}));
    out.push({ id: row.id, sent: n, finished });
  }
  return out;
}

module.exports = { runDue, validEmail };
