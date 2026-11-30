const request = require('supertest');
const { createTestDb, createTestApp, insertUser } = require('./helpers');
const itemsRouter = require('../routes/items');

function makeApp(db) {
  return createTestApp(db, { '/api/items': itemsRouter });
}

let db, app, user;

beforeEach(() => {
  db = createTestDb();
  app = makeApp(db);
  user = insertUser(db);
});

async function login(agent, userId) {
  await agent.post('/test-login').send({ userId });
}

test('GET /api/items returns 401 when not logged in', async () => {
  const res = await request(app).get('/api/items');
  expect(res.status).toBe(401);
});

test('GET /api/items returns empty array for new user', async () => {
  const agent = request.agent(app);
  await login(agent, user.id);
  const res = await agent.get('/api/items');
  expect(res.status).toBe(200);
  expect(res.body).toEqual([]);
});

test('POST /api/items creates an item', async () => {
  const agent = request.agent(app);
  await login(agent, user.id);
  const res = await agent.post('/api/items').send({
    platform: 'eBay', order_nr: 'ORD-1', date: '2026-01-01',
    buy_price: 50, status: 'Lager'
  });
  expect(res.status).toBe(201);
  expect(res.body.id).toBeTruthy();
});

test('POST /api/items rejects invalid status', async () => {
  const agent = request.agent(app);
  await login(agent, user.id);
  const res = await agent.post('/api/items').send({
    platform: 'eBay', order_nr: 'ORD-1', date: '2026-01-01',
    buy_price: 50, status: 'INVALID'
  });
  expect(res.status).toBe(400);
});

test('PUT /api/items/:id updates own item', async () => {
  const agent = request.agent(app);
  await login(agent, user.id);
  const createRes = await agent.post('/api/items').send({
    platform: 'eBay', order_nr: 'ORD-2', date: '2026-01-01',
    buy_price: 50, status: 'Lager'
  });
  const id = createRes.body.id;

  const res = await agent.put(`/api/items/${id}`).send({ status: 'Verkauft', sell_price: 80 });
  expect(res.status).toBe(200);
  expect(res.body.status).toBe('Verkauft');
});

test("PUT /api/items/:id cannot update another user's item", async () => {
  const agent = request.agent(app);
  await login(agent, user.id);
  const createRes = await agent.post('/api/items').send({
    platform: 'eBay', order_nr: 'ORD-3', date: '2026-01-01',
    buy_price: 50, status: 'Lager'
  });
  const id = createRes.body.id;

  const other = insertUser(db, { discord_id: 'other_discord' });
  const agent2 = request.agent(app);
  await login(agent2, other.id);
  const res = await agent2.put(`/api/items/${id}`).send({ status: 'Verkauft' });
  expect(res.status).toBe(403);
});

test('DELETE /api/items/:id removes own item', async () => {
  const agent = request.agent(app);
  await login(agent, user.id);
  const createRes = await agent.post('/api/items').send({
    platform: 'eBay', order_nr: 'ORD-4', date: '2026-01-01',
    buy_price: 50, status: 'Lager'
  });
  const id = createRes.body.id;

  const res = await agent.delete(`/api/items/${id}`);
  expect(res.status).toBe(200);

  const list = await agent.get('/api/items');
  expect(list.body).toHaveLength(0);
});

test('POST /api/items/import imports from old JSON format', async () => {
  const agent = request.agent(app);
  await login(agent, user.id);
  const backup = [
    { platform: 'eBay', order: 'IMP-1', date: '2025-01-01', buy: 30, sell: 60, status: 'Verkauft' },
    { platform: 'Kleinanzeigen', order: 'IMP-2', date: '2025-02-01', buy: 20, status: 'Lager' }
  ];
  const res = await agent.post('/api/items/import').send(backup);
  expect(res.status).toBe(200);
  expect(res.body.imported).toBe(2);

  const list = await agent.get('/api/items');
  expect(list.body).toHaveLength(2);
});

test('POST /api/items creates a lot without order_nr', async () => {
  const agent = request.agent(app);
  await login(agent, user.id);
  const res = await agent.post('/api/items').send({
    platform: 'eBay', title: 'Tastatur-Keys', date: '2026-01-01',
    buy_price: 10, status: 'Lager', is_lot: 1, owned: 1, part_price: 2, lot_qty: 5
  });
  expect(res.status).toBe(201);
  expect(res.body.is_lot).toBe(1);
  expect(res.body.owned).toBe(1);
  expect(res.body.part_price).toBe(2);
});

test('POST /api/items creates a part-sale linked to a lot (no order_nr)', async () => {
  const agent = request.agent(app);
  await login(agent, user.id);
  const lot = await agent.post('/api/items').send({
    platform: 'eBay', title: 'Tastatur', date: '2026-01-01', buy_price: 10, status: 'Lager', is_lot: 1, lot_qty: 5
  });
  const part = await agent.post('/api/items').send({
    platform: 'eBay', title: 'Taste W', date: '2026-02-01',
    buy_price: 0, sell_price: 2, status: 'Verkauft', parent_id: lot.body.id
  });
  expect(part.status).toBe(201);
  expect(part.body.parent_id).toBe(lot.body.id);
});

test('DELETE lot also removes its part-sales', async () => {
  const agent = request.agent(app);
  await login(agent, user.id);
  const lot = await agent.post('/api/items').send({
    platform: 'eBay', title: 'Tastatur', date: '2026-01-01', buy_price: 10, status: 'Lager', is_lot: 1, lot_qty: 5
  });
  await agent.post('/api/items').send({
    platform: 'eBay', title: 'Taste W', date: '2026-02-01', buy_price: 0, sell_price: 2, status: 'Verkauft', parent_id: lot.body.id
  });
  await agent.delete(`/api/items/${lot.body.id}`);
  const list = await agent.get('/api/items');
  expect(list.body).toHaveLength(0);
});

test('POST/PUT /api/items round-trips sold_date', async () => {
  const agent = request.agent(app);
  await login(agent, user.id);
  const created = await agent.post('/api/items').send({
    platform: 'eBay', order_nr: 'SD-1', date: '2026-07-02',
    buy_price: 20, sell_price: 35, status: 'Verkauft', sold_date: '2026-07-08'
  });
  expect(created.status).toBe(201);
  expect(created.body.date).toBe('2026-07-02');      // Kaufdatum
  expect(created.body.sold_date).toBe('2026-07-08'); // Verkaufsdatum

  const upd = await agent.put(`/api/items/${created.body.id}`).send({ sold_date: '2026-07-07' });
  expect(upd.status).toBe(200);
  expect(upd.body.sold_date).toBe('2026-07-07');
});

test('items without sold_date keep it null (fallback to date in UI)', async () => {
  const agent = request.agent(app);
  await login(agent, user.id);
  const res = await agent.post('/api/items').send({
    platform: 'eBay', order_nr: 'SD-2', date: '2026-07-02', buy_price: 5, status: 'Lager'
  });
  expect(res.status).toBe(201);
  expect(res.body.sold_date).toBeNull();
});

test('POST /api/items still requires order_nr for normal items', async () => {
  const agent = request.agent(app);
  await login(agent, user.id);
  const res = await agent.post('/api/items').send({
    platform: 'eBay', date: '2026-01-01', buy_price: 5, status: 'Lager'
  });
  expect(res.status).toBe(400);
});

test('POST /api/items/import skips duplicate order_nr', async () => {
  const agent = request.agent(app);
  await login(agent, user.id);
  await agent.post('/api/items').send({
    platform: 'eBay', order_nr: 'DUP-1', date: '2026-01-01', buy_price: 10, status: 'Lager'
  });
  const res = await agent.post('/api/items/import').send([
    { platform: 'eBay', order: 'DUP-1', date: '2026-01-01', buy: 10, status: 'Lager' }
  ]);
  expect(res.status).toBe(200);
  expect(res.body.imported).toBe(0);
  expect(res.body.skipped).toBe(1);
});
describe('Bereich, Versand und Stückzahl', () => {
  const lotBody = { platform: 'eBay', title: 'Plushies', date: '2026-11-04', buy_price: 36.59, status: 'Gekauft', is_lot: 1 };

  test('neue Felder werden gespeichert, Bereich ist standardmäßig Reselling', async () => {
    const agent = request.agent(app);
    await login(agent, user.id);
    const plain = await agent.post('/api/items').send({ platform: 'eBay', order_nr: 'A1', date: '2026-01-01', buy_price: 1, status: 'Lager' });
    expect(plain.body.segment).toBe('reselling');
    expect(plain.body.shipping_cost).toBe(0);
    const lot = await agent.post('/api/items').send({ ...lotBody, segment: 'handel', lot_qty: 7, part_price: 17.99, part_shipping: 4.19 });
    expect(lot.status).toBe(201);
    expect(lot.body).toMatchObject({ segment: 'handel', lot_qty: 7, part_price: 17.99, part_shipping: 4.19 });
    const sold = await agent.put(`/api/items/${plain.body.id}`).send({ status: 'Verkauft', sell_price: 10, shipping_cost: 4.19 });
    expect(sold.body.shipping_cost).toBe(4.19);
  });

  test('ein Lot braucht eine Stückzahl von mindestens 1', async () => {
    const agent = request.agent(app);
    await login(agent, user.id);
    expect((await agent.post('/api/items').send(lotBody)).status).toBe(400);
    expect((await agent.post('/api/items').send({ ...lotBody, lot_qty: 0 })).status).toBe(400);
    expect((await agent.post('/api/items').send({ ...lotBody, lot_qty: 1.5 })).status).toBe(400);
    const plain = await agent.post('/api/items').send({ platform: 'eBay', order_nr: 'A2', date: '2026-01-01', buy_price: 1, status: 'Lager' });
    expect((await agent.put(`/api/items/${plain.body.id}`).send({ is_lot: 1 })).status).toBe(400);
    expect((await agent.put(`/api/items/${plain.body.id}`).send({ is_lot: 1, lot_qty: 3 })).status).toBe(200);
  });

  test('ungültiger Bereich und negativer Versand werden abgelehnt', async () => {
    const agent = request.agent(app);
    await login(agent, user.id);
    const base = { platform: 'eBay', order_nr: 'A3', date: '2026-01-01', buy_price: 1, status: 'Lager' };
    expect((await agent.post('/api/items').send({ ...base, segment: 'dropshipping' })).status).toBe(400);
    expect((await agent.post('/api/items').send({ ...base, shipping_cost: -1 })).status).toBe(400);
    const ok = await agent.post('/api/items').send(base);
    expect((await agent.put(`/api/items/${ok.body.id}`).send({ segment: 'x' })).status).toBe(400);
    expect((await agent.put(`/api/items/${ok.body.id}`).send({ shipping_cost: -1 })).status).toBe(400);
  });

  test('Export und Import behalten die neuen Felder, alte Backups bleiben importierbar', async () => {
    const agent = request.agent(app);
    await login(agent, user.id);
    await agent.post('/api/items').send({ ...lotBody, order_nr: 'L1', segment: 'handel', lot_qty: 7, part_shipping: 4.19 });
    const exported = (await agent.get('/api/items/export')).body;
    expect(exported[0]).toMatchObject({ segment: 'handel', lot_qty: 7, part_shipping: 4.19, shipping_cost: 0 });
    const res = await agent.post('/api/items/import').send([
      { order: 'I1', platform: 'eBay', buy: 5, status: 'Lager', segment: 'handel', shipping_cost: 2 },
      { order: 'I2', platform: 'eBay', buy: 5, status: 'Lager', is_lot: 1 },
    ]);
    expect(res.body.imported).toBe(2);
    const list = (await agent.get('/api/items')).body;
    expect(list.find((i) => i.order_nr === 'I1')).toMatchObject({ segment: 'handel', shipping_cost: 2 });
    expect(list.find((i) => i.order_nr === 'I2').segment).toBe('reselling');
  });
});

describe('Erstattung', () => {
  const sale = { platform: 'eBay', order_nr: 'R1', date: '2026-11-10', buy_price: 3, status: 'Verkauft', sell_price: 9, shipping_cost: 1.8 };

  test('Erstattung buchen, ändern und wieder entfernen', async () => {
    const agent = request.agent(app);
    await login(agent, user.id);
    const created = await agent.post('/api/items').send(sale);
    expect(created.body.refund_amount).toBeNull();
    const refunded = await agent.put(`/api/items/${created.body.id}`).send({ refund_amount: 9, refund_date: '2026-11-30' });
    expect(refunded.status).toBe(200);
    expect(refunded.body).toMatchObject({ refund_amount: 9, refund_date: '2026-11-30', status: 'Verkauft' });
    const undone = await agent.put(`/api/items/${created.body.id}`).send({ refund_amount: null, refund_date: null });
    expect(undone.body).toMatchObject({ refund_amount: null, refund_date: null });
  });

  test('ungültige Erstattung wird abgelehnt', async () => {
    const agent = request.agent(app);
    await login(agent, user.id);
    const created = await agent.post('/api/items').send(sale);
    expect((await agent.put(`/api/items/${created.body.id}`).send({ refund_amount: -1 })).status).toBe(400);
    expect((await agent.put(`/api/items/${created.body.id}`).send({ refund_amount: 9, refund_date: '30.11.2026' })).status).toBe(400);
  });

  test('Export und Import behalten die Erstattung', async () => {
    const agent = request.agent(app);
    await login(agent, user.id);
    await agent.post('/api/items').send({ ...sale, refund_amount: 9, refund_date: '2026-11-30' });
    const exported = (await agent.get('/api/items/export')).body;
    expect(exported[0]).toMatchObject({ refund_amount: 9, refund_date: '2026-11-30' });
    await agent.post('/api/items/import').send([{ ...exported[0], order: 'R2' }]);
    const list = (await agent.get('/api/items')).body;
    expect(list.find((i) => i.order_nr === 'R2')).toMatchObject({ refund_amount: 9, refund_date: '2026-11-30' });
  });
});
