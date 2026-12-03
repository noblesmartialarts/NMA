// CRM → scheduled broadcasts (signed-in CRM users only).
// POST {op:'schedule', sendAt, subject, emails:[{to,name,text,html}], texts:[{to,name,body}]} → {id}
// POST {op:'list'}            → recent scheduled/sent broadcasts (without message bodies)
// POST {op:'cancel', id}      → cancels one that hasn't started sending
// POST {op:'send-now', id}    → moves a scheduled one to now (the next run, within 5 minutes)
const S = require('../lib/session');
const B = require('../lib/bcast');

exports.handler = async (event) => {
  if (event.httpMethod !== 'POST') return S.json(405, { error: 'method_not_allowed' });
  const user = await S.requireUser(event);
  if (user.error) return user.error;
  let body;
  try { body = JSON.parse(event.body || '{}'); } catch (e) { return S.json(400, { error: 'bad_json' }); }
  const op = body.op;

  if (op === 'schedule') {
    const at = Date.parse(body.sendAt);
    if (!at || at < Date.now() - 60e3) return S.json(400, { error: 'Pick a time in the future.' });
    if (at > Date.now() + 60 * 864e5) return S.json(400, { error: 'Pick a time within the next 60 days.' });
    const subject = String(body.subject || '').slice(0, 300).trim();
    const emails = (Array.isArray(body.emails) ? body.emails : []).slice(0, 500)
      .filter(e => e && B.validEmail(e.to)).map(e => ({ to: String(e.to), name: String(e.name || '').slice(0, 120), text: String(e.text || '').slice(0, 60000), html: String(e.html || '').slice(0, 200000) }));
    const texts = (Array.isArray(body.texts) ? body.texts : []).slice(0, 500)
      .filter(t => t && /^\+\d{10,15}$/.test(String(t.to || ''))).map(t => ({ to: String(t.to), name: String(t.name || '').slice(0, 120), body: String(t.body || '').slice(0, 1600) }));
    if (emails.length && !subject) return S.json(400, { error: 'Add a subject.' });
    if (!emails.length && !texts.length) return S.json(400, { error: 'No one to send to.' });
    const r = await S.supa('POST', '/rest/v1/scheduled_broadcasts', { created_by: user.email, send_at: new Date(at).toISOString(), subject, emails, texts }, 'return=representation');
    if (!r.ok) return S.json(500, { error: 'Couldn\'t save the schedule (' + r.status + ').' });
    const row = (await r.json())[0];
    return S.json(200, { id: row.id, sendAt: row.send_at });
  }

  if (op === 'list') {
    const r = await S.supa('GET', '/rest/v1/scheduled_broadcasts?order=send_at.desc&limit=25&select=id,created_at,created_by,send_at,status,subject,sent_at,error,emails,texts');
    const list = r.ok ? await r.json() : [];
    return S.json(200, { list: list.map(x => ({
      id: x.id, createdAt: x.created_at, sendAt: x.send_at, status: x.status, subject: x.subject, sentAt: x.sent_at, error: x.error,
      emails: x.emails.length, emailsSent: x.emails.filter(e => e.done && e.ok).length, emailsFailed: x.emails.filter(e => e.done && !e.ok).map(e => e.name || e.to),
      texts: x.texts.length, textsSent: x.texts.filter(t => t.done && t.ok).length,
      to: x.emails.map(e => e.name || e.to).concat(x.texts.map(t => (t.name || t.to) + ' (text)')).slice(0, 200) })) });
  }

  if (op === 'cancel' || op === 'send-now') {
    const id = parseInt(body.id, 10);
    if (!id) return S.json(400, { error: 'Missing id' });
    const patch = op === 'cancel' ? { status: 'cancelled' } : { send_at: new Date().toISOString() };
    const r = await S.supa('PATCH', '/rest/v1/scheduled_broadcasts?id=eq.' + id + '&status=eq.scheduled', patch, 'return=representation');
    const row = r.ok ? (await r.json())[0] : null;
    if (!row) return S.json(400, { error: 'It has already started sending.' });
    return S.json(200, { ok: true });
  }

  return S.json(400, { error: 'Unknown request' });
};
