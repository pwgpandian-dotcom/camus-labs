// Stock helpers. All stock changes go through here so the audit trail is always written.
const { HttpError } = require('./errors');
const { publish } = require('./events');

// Change stock of one product in one outlet. Negative change = remove.
// The "stock + change >= 0" check is inside the UPDATE itself, so two outlets / two cashiers
// selling the last item at the same moment cannot both succeed (no overselling).
async function changeStock(t, { storeId, outletId, productId, change, reason, orderId = null, transferId = null, userId = null, name }) {
  await t.query(`INSERT INTO outlet_products (outlet_id, product_id) VALUES ($1,$2) ON CONFLICT DO NOTHING`, [outletId, productId]);
  const row = await t.one(`UPDATE outlet_products SET stock = stock + $3
    WHERE outlet_id = $1 AND product_id = $2 AND stock + $3 >= 0 RETURNING stock`, [outletId, productId, change]);
  if (!row) {
    const cur = await t.one('SELECT stock FROM outlet_products WHERE outlet_id = $1 AND product_id = $2', [outletId, productId]);
    throw new HttpError(409, `Not enough stock for "${name || 'product ' + productId}" (available ${cur.stock}, needed ${-change})`);
  }
  await t.query(`INSERT INTO stock_movements (store_id, outlet_id, product_id, change, reason, order_id, transfer_id, user_id)
    VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`, [storeId, outletId, productId, change, reason, orderId, transferId, userId]);
  t.afterCommit?.(() => publish({ type: 'stock.changed', store_id: storeId, outlet_id: outletId,
    data: { product_id: productId, change, stock: row.stock, reason } }));
  return row.stock;
}

module.exports = { changeStock };
