'use strict';

const fs = require('node:fs');
function createAudit({ DATA_ROOT, AUDIT_FILE, sessionFor, clientIp, loadUsers }) {
  function audit(req, action, detail = {}) {
    try {
      fs.mkdirSync(DATA_ROOT, { recursive: true });
      if (fs.existsSync(AUDIT_FILE) && fs.statSync(AUDIT_FILE).size > 5 * 1024 * 1024) {
        try {
          fs.unlinkSync(`${AUDIT_FILE}.1`);
        } catch {}
        fs.renameSync(AUDIT_FILE, `${AUDIT_FILE}.1`);
      }
      const actorId = detail.actorId || sessionFor(req)?.user?.id || detail.userId || null;
      fs.appendFileSync(
        AUDIT_FILE,
        JSON.stringify({ at: new Date().toISOString(), ip: clientIp(req), action, actorId, ...detail }) +
          '\n',
        { mode: 0o600 },
      );
      return true;
    } catch (error) {
      console.error(`Audit persistence failed: ${error.message}`);
      return false;
    }
  }
  function auditEntries(limit = 100) {
    try {
      const users = loadUsers(),
        userName = (id) =>
          users.find((user) => user.id === id)?.displayName ||
          users.find((user) => user.id === id)?.username ||
          null;
      return fs
        .readFileSync(AUDIT_FILE, 'utf8')
        .trim()
        .split('\n')
        .filter(Boolean)
        .slice(-Math.max(1, Math.min(300, Number(limit) || 100)))
        .reverse()
        .map((line) => {
          try {
            const x = JSON.parse(line),
              actorId = x.actorId || x.userId || null,
              targetUserId = x.actorId && x.userId && x.actorId !== x.userId ? x.userId : null;
            return {
              at: x.at,
              action: x.action,
              actorId,
              actor: userName(actorId) || x.username || 'System',
              targetUserId,
              targetUser: userName(targetUserId),
              source: x.ip || null,
              service: x.service || null,
              title: x.title || null,
              reason: x.reason || null,
              requestId: x.requestId || null,
              linked: typeof x.linked === 'boolean' ? x.linked : null,
              unsafeRejected: Boolean(x.unsafeRejected),
              fields: Array.isArray(x.fields)
                ? x.fields
                    .map(String)
                    .filter((field) => field !== 'smtpPass')
                    .slice(0, 30)
                : [],
            };
          } catch {
            return null;
          }
        })
        .filter(Boolean);
    } catch {
      return [];
    }
  }

  return { audit, auditEntries };
}

module.exports = { createAudit };
