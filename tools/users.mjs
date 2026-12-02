// Manage who may use Silfab Procure from the server PC. The Admin page in the app does the same
// for admins; this command is the way back in if nobody can reach that page. Changes are written
// to the same append-only change log, recorded as made from the command line.
//
//   npm run users                                              list everyone
//   npm run users -- add a@x.com b@y.com [--role read|operate|admin] [--level 0-100]
//   npm run users -- set a@x.com [--role ...] [--level ...]    change role and/or level
//   npm run users -- remove a@x.com                            remove (their history stays)
import os from 'node:os';
import pg from 'pg';

const argv = process.argv.slice(2);
const opt = (name) => {
  const i = argv.indexOf(`--${name}`);
  if (i < 0) return undefined;
  const v = argv[i + 1];
  argv.splice(i, 2);
  return v;
};
const role = opt('role');
const levelArg = opt('level');
const [cmd = 'list', ...rest] = argv;
const emails = rest.map((e) => e.trim().toLowerCase()).filter(Boolean);
const by = `command line (${os.userInfo().username})`;

const db = new pg.Client();
await db.connect();
try {
  if (role !== undefined && !['read', 'operate', 'admin'].includes(role)) throw new Error('--role must be read, operate or admin');
  const level = levelArg === undefined ? undefined : Number(levelArg);
  if (level !== undefined && !(Number.isInteger(level) && level >= 0 && level <= 100)) throw new Error('--level must be a whole number from 0 to 100');
  if (cmd !== 'list') {
    if (!['add', 'set', 'remove'].includes(cmd)) throw new Error(`Unknown command "${cmd}". Use list, add, set or remove.`);
    if (!emails.length) throw new Error(`Give at least one email: npm run users -- ${cmd} person@company.com`);
    const bad = emails.filter((e) => !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(e));
    if (bad.length) throw new Error(`Not an email address: ${bad.join(', ')}`);
  }
  for (const e of emails) {
    await db.query('begin');
    const old = (await db.query('select role, level from procure.app_user where email = $1 for update', [e])).rows[0];
    let msg;
    if (cmd === 'add') {
      if (old) msg = `Already on the list: ${e}`;
      else {
        const n = { role: role ?? 'read', level: level ?? 0 };
        await db.query('insert into procure.app_user (email, role, level) values ($1, $2, $3)', [e, n.role, n.level]);
        await db.query("select procure.log_admin($1, 'user', $2, 'add', null, $3)", [by, e, n]);
        msg = `Added ${e} (${n.role}, level ${n.level})`;
      }
    } else if (!old) {
      msg = `Not on the list: ${e}`;
    } else if (cmd === 'set') {
      const n = { role: role ?? old.role, level: level ?? old.level };
      if (n.role === old.role && n.level === old.level) msg = `No change for ${e}`;
      else {
        await db.query('update procure.app_user set role = $2, level = $3 where email = $1', [e, n.role, n.level]);
        await db.query("select procure.log_admin($1, 'user', $2, 'update', $3, $4)", [by, e, old, n]);
        msg = `Updated ${e} (${n.role}, level ${n.level})`;
      }
    } else {
      await db.query('delete from procure.app_user where email = $1', [e]);
      await db.query("select procure.log_admin($1, 'user', $2, 'remove', $3, null)", [by, e, old]);
      msg = `Removed ${e}`;
    }
    await db.query('commit');
    console.log(msg);
  }
  const { rows } = await db.query('select email, role, level, added_at from procure.app_user order by email');
  console.log(`\nAccess list (${rows.length}):`);
  for (const r of rows) {
    console.log(`  ${r.email.padEnd(36)} ${r.role.padEnd(8)} level ${String(r.level).padStart(3)}   added ${r.added_at.toISOString().slice(0, 10)}`);
  }
  if (!rows.some((r) => r.role === 'admin')) console.log('\nWarning: nobody is an admin, so nobody can open the Admin page.');
} catch (e) {
  await db.query('rollback').catch(() => {});
  console.error(e.message);
  process.exitCode = 1;
} finally {
  await db.end();
}
