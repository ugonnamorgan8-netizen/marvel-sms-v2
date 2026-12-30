// A map of the app's API for the assistant, read from the route files themselves so it never goes stale:
// method, path, who may call it, the body and query fields the handler reads, and the comment above it.
// Each user only sees the routes their role can use.
const fs = require('fs');
const path = require('path');
const { PERMS } = require('../auth');

const DIR = path.join(__dirname, '..', 'routes');
const MOUNT = { 'auth.js': '/auth' };
let cache = null;

function parse() {
  if (cache) return cache;
  const out = [];
  for (const file of fs.readdirSync(DIR).filter((f) => f.endsWith('.js')).sort()) {
    const src = fs.readFileSync(path.join(DIR, file), 'utf8').replace(/\r\n/g, '\n');
    const re = /(?:^|\n)((?:[ \t]*\/\*\*(?:(?!\*\/)[\s\S])*\*\/[ \t]*\n|[ \t]*\/\/[^\n]*\n)*)\s*(?:router|pub)\.(get|post|put|patch|delete)\('([^']+)'([^\n]*)/g;
    const hits = [...src.matchAll(re)];
    hits.forEach((m, i) => {
      const start = m.index + m[0].length;
      const end = i + 1 < hits.length ? hits[i + 1].index : src.length;
      const body = src.slice(start, Math.min(end, start + 6000));
      const head = m[4] + body.slice(0, 400);
      const perms = [...(m[4].match(/requirePerm\(([^)]*)\)/)?.[1].matchAll(/'([^']+)'/g) || [])].map((x) => x[1]);
      const fields = new Set([...body.matchAll(/req\.body\.(\w+)/g)].map((x) => x[1]));
      for (const d of body.matchAll(/const \{([^}]+)\} = req\.body/g)) d[1].split(',').forEach((k) => { const n = k.trim().split(/[\s:=]/)[0]; if (n) fields.add(n); });
      const query = new Set([...body.matchAll(/req\.query\.(\w+)/g)].map((x) => x[1]));
      const note = m[1].replace(/\/\*\*|\*\/|^\s*\*\s?|^\s*\/\/\s?/gm, '').replace(/\s+/g, ' ').trim().slice(0, 220);
      const roles = [];
      const rm = head.match(/req\.user\.role !== '(\w+)'/);
      if (rm) roles.push(rm[1]);
      if (/devOnly/.test(m[4]) || (file === 'devtools.js')) roles.push(file === 'accounts.js' ? 'developer_or_ceo' : 'developer');
      out.push({ method: m[2].toUpperCase(), path: (MOUNT[file] || '') + m[3], perms, roles, fields: [...fields], query: [...query], note, file });
    });
  }
  cache = out;
  return out;
}

const allowed = (r, user) => {
  if (r.perms.length && !r.perms.some((p) => (PERMS[p] || []).includes(user.role))) return false;
  if (r.roles.includes('developer') && user.role !== 'developer') return false;
  if (r.roles.includes('developer_or_ceo') && !['developer', 'ceo'].includes(user.role)) return false;
  if (r.roles.length === 1 && !['developer', 'developer_or_ceo'].includes(r.roles[0]) && r.roles[0] !== user.role) return false;
  return true;
};

/** Compact text listing of the routes this user can call. */
function forUser(user) {
  return parse().filter((r) => allowed(r, user)).map((r) =>
    `${r.method} ${r.path}${r.fields.length ? ` body{${r.fields.join(',')}}` : ''}${r.query.length ? ` query{${r.query.join(',')}}` : ''}${r.note ? ` — ${r.note}` : ''}`).join('\n');
}

module.exports = { parse, forUser };
