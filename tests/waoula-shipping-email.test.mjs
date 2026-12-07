import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';

const { PGlite } = await import(process.env.PGLITE_MODULE || '@electric-sql/pglite');

const table = 'public.waoula_shipping_email_dispatches';
const fixture = `
  create role anon;
  create role authenticated;
  create role service_role bypassrls;
  alter default privileges in schema public grant all on tables to public, anon, authenticated, service_role;
  create table public.orders (id integer primary key, shipping_status text);
  insert into public.orders values
    (1, 'expediee'), (2, 'expedie'), (3, ' SHIPPED '), (4, 'livree'), (5, 'delivered'),
    (6, 'a_preparer'), (7, null);
`;

async function asRole(db, role, inspect) {
  return db.transaction(async tx => {
    await tx.exec(`set local role ${role}`);
    return inspect(tx);
  });
}

async function registered(db) {
  const { rows } = await db.query(`select order_id, state from ${table} order by order_id`);
  return rows.map(({order_id, state}) => [order_id, state]);
}

async function attempt(db, orderId, state = 'sending') {
  return asRole(db, 'service_role', tx =>
    tx.query(`insert into ${table} (order_id, state) values ($1, $2)`, [orderId, state])
  );
}

test('WAOULA shipping email dispatch registry', async t => {
  const migration = await readFile(new URL('../supabase-update-shipping-email.sql', import.meta.url), 'utf8');
  const rollback = await readFile(new URL('../supabase-rollback-shipping-email.sql', import.meta.url), 'utf8');
  const db = new PGlite();
  try {
    await db.exec(fixture);
    const originalOrders = (await db.query('select * from public.orders order by id')).rows;
    await db.exec(migration);

    await t.test('seeds only existing shipped and delivered orders without changing orders', async () => {
      assert.deepEqual(await registered(db), [
        ['1', 'legacy'], ['2', 'legacy'], ['3', 'legacy'], ['4', 'legacy'], ['5', 'legacy']
      ]);
      assert.deepEqual((await db.query('select * from public.orders order by id')).rows, originalOrders);
    });

    await t.test('overrides broad default grants and enables RLS', async () => {
      const { rows } = await db.query(
        'select relrowsecurity from pg_class where oid = $1::regclass',
        [table]
      );
      assert.ok(rows[0].relrowsecurity);
      for (const role of ['anon', 'authenticated']) {
        await assert.rejects(asRole(db, role, tx => tx.query(`select * from ${table}`)), {code: '42501'});
        await assert.rejects(asRole(db, role, tx =>
          tx.query(`insert into ${table} (order_id, state) values ('6', 'sending')`)
        ), {code: '42501'});
        await assert.rejects(asRole(db, role, tx =>
          tx.query(`update ${table} set state = 'sent' where order_id = '1'`)
        ), {code: '42501'});
      }
      const { rows: acl } = await db.query(`
        select privilege_type from pg_class,
          aclexplode(relacl) where oid = $1::regclass and grantee = 0
      `, [table]);
      assert.deepEqual(acl, []);

      await assert.rejects(asRole(db, 'service_role', tx => tx.query(`delete from ${table} where order_id = '1'`)), {code: '42501'});
      await assert.rejects(asRole(db, 'service_role', tx => tx.query(`truncate ${table}`)), {code: '42501'});
    });

    await t.test('can remove an unused registry during rollback', async () => {
      await db.exec(rollback);
      const { rows } = await db.query('select to_regclass($1) as registry', [table]);
      assert.equal(rows[0].registry, null);
      await db.exec(rollback);
      await db.exec(migration);
    });

    await t.test('lets the service reserve each order exactly once', async () => {
      await assert.rejects(attempt(db, '1'), {code: '23505'});
      await assert.rejects(attempt(db, '6', 'unexpected'), {code: '23514'});
      await attempt(db, '6');
      await assert.rejects(attempt(db, '6'), {code: '23505'});
      await asRole(db, 'service_role', async tx => {
        const { rows } = await tx.query(`
          update ${table}
          set state = 'sent', provider_message_id = 'fixture-message', updated_at = now()
          where order_id = '6' and state = 'sending'
          returning state, provider_message_id
        `);
        assert.deepEqual(rows, [{state: 'sent', provider_message_id: 'fixture-message'}]);
      });
      await assert.rejects(attempt(db, '6'), {code: '23505'});
    });

    await t.test('preserves active, completed and uncertain reservations on rerun and rollback', async () => {
      await attempt(db, '7', 'uncertain');
      await attempt(db, '8');
      await db.query("update public.orders set shipping_status = 'expediee' where id in (6, 7)");
      await db.exec(migration);
      const expected = [
        ['1', 'legacy'], ['2', 'legacy'], ['3', 'legacy'], ['4', 'legacy'], ['5', 'legacy'],
        ['6', 'sent'], ['7', 'uncertain'], ['8', 'sending']
      ];
      assert.deepEqual(await registered(db), expected);
      await db.exec(rollback);
      assert.deepEqual(await registered(db), expected);
      await assert.rejects(attempt(db, '6'), {code: '23505'});
      await assert.rejects(attempt(db, '7'), {code: '23505'});
      await assert.rejects(attempt(db, '8'), {code: '23505'});
    });
  } finally {
    await db.close();
  }
});
