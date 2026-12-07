import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';

const { PGlite } = await import(process.env.PGLITE_MODULE || '@electric-sql/pglite');

const adminId = '994d29a0-8948-48f6-b685-d6fe0fc3e58e';
const customerId = '00000000-0000-4000-8000-000000000001';
const adminEmail = 'waoula.boutique@gmail.com';

const fixture = `
  create role anon;
  create role authenticated;
  create role service_role bypassrls;
  create schema auth;
  create schema storage;

  create table auth.users (id uuid primary key, email text not null);
  create function auth.jwt() returns jsonb language sql stable as $$
    select coalesce(nullif(current_setting('request.jwt.claims', true), ''), '{}')::jsonb
  $$;
  create function auth.uid() returns uuid language sql stable as $$
    select nullif(auth.jwt()->>'sub', '')::uuid
  $$;
  create function auth.role() returns text language sql stable as $$
    select auth.jwt()->>'role'
  $$;

  create table public.products (id integer primary key, active boolean not null, name text);
  create table public.product_variants (
    id integer primary key,
    product_id integer not null references public.products,
    active boolean not null,
    stock integer
  );
  create table public.site_settings (id integer primary key, shop_name text);
  create table public.orders (id integer primary key, shipping_status text);
  create table public.order_items (id integer primary key, order_id integer not null references public.orders);
  create table storage.buckets (id text primary key, public boolean not null);
  create table storage.objects (id integer primary key, bucket_id text not null references storage.buckets, name text);

  insert into public.products values (1, true, 'Visible'), (2, false, 'Brouillon');
  insert into public.product_variants values (1, 1, true, 4), (2, 1, false, 2), (3, 2, true, 6);
  insert into public.site_settings values (1, 'WAOULA'), (2, 'Autre');
  insert into public.orders values (1, 'À préparer');
  insert into public.order_items values (1, 1);
  insert into storage.buckets values ('site-assets', true), ('other-bucket', false);
  insert into storage.objects values (1, 'site-assets', 'logo.png'), (2, 'other-bucket', 'archive.png');

  grant usage on schema public, auth, storage to anon, authenticated, service_role;
  grant select, insert, update, delete on all tables in schema public, storage to anon, authenticated, service_role;

  alter table public.products enable row level security;
  alter table public.product_variants enable row level security;
  alter table public.site_settings enable row level security;
  alter table public.orders enable row level security;
  alter table public.order_items enable row level security;
  alter table storage.objects enable row level security;

  create policy "Legacy products" on public.products to anon, authenticated using (true) with check (true);
  create policy "Legacy variants" on public.product_variants to anon, authenticated using (true) with check (true);
  create policy "Legacy settings" on public.site_settings to anon, authenticated using (true) with check (true);
  create policy "Legacy orders" on public.orders to anon, authenticated using (true) with check (true);
  create policy "Legacy order items" on public.order_items to anon, authenticated using (true) with check (true);
  create policy "Public reads site assets" on storage.objects for select to anon, authenticated
    using (bucket_id = 'site-assets');
  create policy "Legacy assets" on storage.objects to anon, authenticated
    using (bucket_id = 'site-assets') with check (bucket_id = 'site-assets');
  create policy "Other bucket" on storage.objects to authenticated
    using (bucket_id = 'other-bucket') with check (bucket_id = 'other-bucket');
`;

const catalogSnapshotQuery = `
  select n.nspname as schema, c.relname as name, c.relrowsecurity, c.relforcerowsecurity, c.relacl::text
  from pg_class c join pg_namespace n on n.oid = c.relnamespace
  where n.nspname in ('public', 'storage', 'auth') and c.relkind = 'r'
  order by 1, 2
`;

async function rlsSnapshot(db) {
  const policies = await db.query(`
    select * from pg_policies
    where schemaname in ('public', 'storage', 'auth')
    order by schemaname, tablename, policyname
  `);
  const tables = await db.query(catalogSnapshotQuery);
  return { policies: policies.rows, tables: tables.rows };
}

async function asRole(db, role, claims, inspect) {
  const rollback = Symbol('rollback fixture writes');
  try {
    await db.transaction(async tx => {
      await tx.exec(`set local role ${role}`);
      await tx.query("select set_config('request.jwt.claims', $1, true)", [JSON.stringify({role, ...claims})]);
      await inspect(tx);
      throw rollback;
    });
  } catch (error) {
    if (error !== rollback) throw error;
  }
}

async function ids(tx, table, expected) {
  const { rows } = await tx.query(`select id from ${table} order by id`);
  assert.deepEqual(rows.map(row => row.id), expected, table);
}

async function returned(tx, sql, expected) {
  const { rows } = await tx.query(sql);
  assert.deepEqual(rows.map(row => row.id), expected, sql);
}

async function deniedInsert(db, role, claims, sql) {
  await assert.rejects(asRole(db, role, claims, tx => tx.query(sql)), {code: '42501'}, sql);
}

const customer = {
  sub: customerId,
  email: adminEmail,
  user_metadata: {role: 'admin', admin: true, email: adminEmail},
  app_metadata: {role: 'admin', admin: true}
};
const admin = {sub: adminId};

async function checkLegacyRole(db) {
  await asRole(db, 'authenticated', customer, async tx => {
    await ids(tx, 'public.products', [1, 2]);
    await ids(tx, 'public.product_variants', [1, 2, 3]);
    await ids(tx, 'public.site_settings', [1, 2]);
    await ids(tx, 'public.orders', [1]);
    await ids(tx, 'public.order_items', [1]);
    await ids(tx, 'storage.objects', [1, 2]);
    await returned(tx, "update public.orders set shipping_status = 'Expédiée' where id = 1 returning id", [1]);
    await returned(tx, "insert into storage.objects values (3, 'site-assets', 'new.png') returning id", [3]);
  });
}

test('WAOULA Supabase RLS migration and rollback', async t => {
  const db = new PGlite();
  try {
    await db.exec(fixture);
    const migration = await readFile(new URL('../supabase-update-admin-security.sql', import.meta.url), 'utf8');
    const rollback = await readFile(new URL('../supabase-rollback-admin-security.sql', import.meta.url), 'utf8');
    const baseline = await rlsSnapshot(db);

    await t.test('refuses migration without the confirmed admin identity', async () => {
      await db.query('insert into auth.users values ($1, $2)', [adminId, 'unexpected@example.test']);
      await assert.rejects(db.exec(migration), /compte administrateur attendu/);
      await db.exec('rollback');
      assert.deepEqual(await rlsSnapshot(db), baseline);
      await db.query('update auth.users set email = $1 where id = $2', [adminEmail, adminId]);
    });

    await t.test('refuses to proceed without the public media bucket or with RLS inactive', async () => {
      await db.exec("update storage.buckets set public = false where id = 'site-assets'");
      await assert.rejects(db.exec(migration), /bucket public site-assets/);
      await db.exec("rollback; update storage.buckets set public = true where id = 'site-assets'");

      await db.exec('alter table public.order_items disable row level security');
      await assert.rejects(db.exec(migration), /RLS inactive pour public.order_items/);
      await db.exec('rollback; alter table public.order_items enable row level security');
      assert.deepEqual(await rlsSnapshot(db), baseline);
    });

    await t.test('installs restrictions beside the original policies', async () => {
      await checkLegacyRole(db);
      await db.exec(migration);
      const installed = await rlsSnapshot(db);
      assert.ok(installed.policies.length > baseline.policies.length);
      for (const policy of baseline.policies) assert.ok(installed.policies.some(row => JSON.stringify(row) === JSON.stringify(policy)), policy.policyname);
      await assert.rejects(db.exec(migration), {code: '42710'});
      await db.exec('rollback');
      assert.deepEqual(await rlsSnapshot(db), installed);
    });

    await t.test('anonymous visitors can read the public catalogue, settings and media', async () => {
      await asRole(db, 'anon', {}, async tx => {
        await ids(tx, 'public.products', [1]);
        await ids(tx, 'public.product_variants', [1]);
        await ids(tx, 'public.site_settings', [1]);
        await ids(tx, 'storage.objects', [1]);
        await ids(tx, 'public.orders', []);
        await ids(tx, 'public.order_items', []);
      });
    });

    await t.test('clients cannot use legacy grants to write store data or reach any orders', async () => {
      for (const [role, claims] of [['anon', {}], ['authenticated', customer]]) {
        await asRole(db, role, claims, async tx => {
          await ids(tx, 'public.products', [1]);
          await ids(tx, 'public.product_variants', [1]);
          await ids(tx, 'public.site_settings', [1]);
          await ids(tx, 'public.orders', []);
          await ids(tx, 'public.order_items', []);
          await returned(tx, "update public.products set name = 'Test' where id = 1 returning id", []);
          await returned(tx, 'update public.product_variants set stock = 9 where id = 1 returning id', []);
          await returned(tx, "update public.site_settings set shop_name = 'Test' where id = 1 returning id", []);
          await returned(tx, "update public.orders set shipping_status = 'Expédiée' where id = 1 returning id", []);
          await returned(tx, 'update public.order_items set order_id = 1 where id = 1 returning id', []);
          await returned(tx, "update storage.objects set name = 'test.png' where id = 1 returning id", []);
          for (const table of ['public.products', 'public.product_variants', 'public.site_settings', 'public.orders', 'public.order_items', 'storage.objects']) {
            await returned(tx, `delete from ${table} where id = 1 returning id`, []);
          }
        });
        for (const sql of [
          "insert into public.products values (3, true, 'Test')",
          'insert into public.product_variants values (4, 1, true, 1)',
          "insert into public.site_settings values (3, 'Test')",
          "insert into public.orders values (2, 'Test')",
          'insert into public.order_items values (2, 1)',
          "insert into storage.objects values (3, 'site-assets', 'test.png')"
        ]) await deniedInsert(db, role, claims, sql);
      }
    });

    await t.test('existing unrelated Storage access is preserved', async () => {
      await asRole(db, 'authenticated', customer, async tx => {
        await ids(tx, 'storage.objects', [1, 2]);
        await returned(tx, "update storage.objects set name = 'existing.png' where id = 2 returning id", [2]);
        await returned(tx, "insert into storage.objects values (3, 'other-bucket', 'new.png') returning id", [3]);
        await returned(tx, 'delete from storage.objects where id = 2 returning id', [2]);
      });
      await deniedInsert(db, 'authenticated', customer, "update storage.objects set bucket_id = 'site-assets' where id = 2");
    });

    await t.test('the confirmed admin retains the controls used by the dashboard', async () => {
      await asRole(db, 'authenticated', admin, async tx => {
        await ids(tx, 'public.products', [1, 2]);
        await ids(tx, 'public.product_variants', [1, 2, 3]);
        await ids(tx, 'public.site_settings', [1, 2]);
        await ids(tx, 'public.orders', [1]);
        await ids(tx, 'public.order_items', [1]);
        await returned(tx, "update public.orders set shipping_status = 'Expédiée' where id = 1 returning id", [1]);
        await returned(tx, 'delete from public.orders where id = 1 returning id', []);
        await returned(tx, 'update public.order_items set order_id = 1 where id = 1 returning id', []);
        await returned(tx, 'delete from public.order_items where id = 1 returning id', []);
        await returned(tx, "insert into public.products values (3, true, 'Test') returning id", [3]);
        await returned(tx, 'insert into public.product_variants values (4, 3, true, 1) returning id', [4]);
        await returned(tx, 'update public.product_variants set stock = 2 where id = 4 returning id', [4]);
        await returned(tx, 'delete from public.product_variants where id = 4 returning id', [4]);
        await returned(tx, 'delete from public.products where id = 3 returning id', [3]);
        await returned(tx, "update public.site_settings set shop_name = 'Test' where id = 1 returning id", [1]);
        await returned(tx, "insert into storage.objects values (3, 'site-assets', 'test.png') returning id", [3]);
        await returned(tx, "update storage.objects set name = 'updated.png' where id = 3 returning id", [3]);
        await returned(tx, 'delete from storage.objects where id = 3 returning id', [3]);
      });
      await deniedInsert(db, 'authenticated', admin, "insert into public.orders values (2, 'Test')");
      await deniedInsert(db, 'authenticated', admin, 'insert into public.order_items values (2, 1)');
    });

    await t.test('trusted server requests still bypass row policies', async () => {
      await asRole(db, 'service_role', {}, async tx => {
        await ids(tx, 'public.products', [1, 2]);
        await ids(tx, 'public.orders', [1]);
        await ids(tx, 'public.order_items', [1]);
        await returned(tx, "insert into public.orders values (2, 'Payée') returning id", [2]);
        await returned(tx, 'insert into public.order_items values (2, 2) returning id', [2]);
        await returned(tx, "update public.orders set shipping_status = 'Expédiée' where id = 2 returning id", [2]);
        await returned(tx, 'delete from public.order_items where id = 2 returning id', [2]);
        await returned(tx, 'delete from public.orders where id = 2 returning id', [2]);
      });
    });

    await t.test('rollback restores the exact former policies and privileges', async () => {
      await db.exec(rollback);
      assert.deepEqual(await rlsSnapshot(db), baseline);
      await checkLegacyRole(db);
    });
  } finally {
    await db.close();
  }
});
