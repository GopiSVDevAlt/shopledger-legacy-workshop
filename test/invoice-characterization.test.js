'use strict';

var test = require('node:test');
var assert = require('node:assert/strict');
var pricing = require('../lib/pricing');
var invoice = require('../lib/invoice');
var orders = require('../lib/orders');
var reports = require('../lib/reports');
var inventory = require('../lib/inventory');
var ledger = require('../lib/ledger');

function orderFixture(overrides) {
  var base = {
    id: 42,
    date: '2026-11-29',
    customer: 'Test Customer',
    paymentMode: 'cash',
    status: 'completed',
    items: [{ id: 1, sku: 'RICE-1', name: 'Rice', hsn: '1006', price: 100, qty: 2 }],
    coupon: '',
    subtotal: 200,
    discount: 0,
    tax: 10,
    total: 210
  };
  Object.keys(overrides || {}).forEach(function (key) { base[key] = overrides[key]; });
  return base;
}

test('invoice figures match the totals used when the customer is billed', function () {
  var item = { id: 1, sku: 'RICE-1', name: 'Rice', hsn: '1006', price: 100, qty: 2 };
  var billed = pricing.computeTotals([item], '');
  var invoiced = invoice.computeInvoiceFigures(orderFixture({
    items: [item],
    subtotal: billed.subtotal,
    discount: billed.discount,
    tax: billed.tax,
    total: billed.total
  }));

  assert.equal(invoiced.subtotal, billed.subtotal);
  assert.equal(invoiced.discount, billed.discount);
  assert.equal(invoiced.tax, billed.tax);
  assert.equal(invoiced.cgst, billed.cgst);
  assert.equal(invoiced.sgst, billed.sgst);
  assert.equal(invoiced.total, billed.total);
  assert.equal(invoiced.rows[0].gstPercent, billed.lines[0].gstPercent);
  assert.equal(invoiced.rows[0].lineTax, billed.lines[0].tax);
});

test('invoice uses the HSN slab used for order pricing', function () {
  var item = { id: 1, sku: 'RICE-1', name: 'Rice', hsn: '1006', price: 100, qty: 2 };
  var billed = pricing.computeTotals([item], '');
  var invoiced = invoice.computeInvoiceFigures(orderFixture({
    subtotal: billed.subtotal,
    discount: billed.discount,
    tax: billed.tax,
    total: billed.total
  }));

  assert.equal(billed.tax, 10);
  assert.equal(billed.total, 210);
  assert.equal(invoiced.rows[0].gstPercent, 5);
  assert.equal(invoiced.tax, billed.tax);
  assert.equal(invoiced.total, billed.total);
});

test('invoice coupon math matches the discount and totals used for order pricing', function () {
  var item = { id: 1, name: 'Rice', hsn: '1006', price: 1000, qty: 1 };
  var billed = pricing.computeTotals([item], 'WELCOME');
  var invoiced = invoice.computeInvoiceFigures(orderFixture({
    items: [item],
    coupon: 'WELCOME',
    subtotal: billed.subtotal,
    discount: billed.discount,
    tax: billed.tax,
    total: billed.total
  }));

  assert.equal(billed.discount, 50);
  assert.equal(billed.tax, 47.5);
  assert.equal(billed.total, 997.5);
  assert.equal(invoiced.discount, billed.discount);
  assert.equal(invoiced.tax, billed.tax);
  assert.equal(invoiced.total, billed.total);
});

test('order creation preserves caller supplied totals and line data in memory', function () {
  var db = { nextOrderId: 1, orders: [] };
  var supplied = { hsn: '1006', gstRate: 0.05, price: 100, qty: 2 };
  var saved = orders.add(db, {
    items: [supplied], subtotal: 200, discount: 0, tax: 10, total: 210
  });

  assert.equal(saved.total, 210);
  assert.equal(saved.items[0].hsn, '1006');
  assert.equal(saved.items[0].gstRate, 0.05);
  assert.equal(db.orders[0], saved);
});

test('invoice applies the SAVE10 cap and the GST slab from each item', function () {
  var items = [
    { id: 1, name: 'Rice', hsn: '1006', price: 1000, qty: 1 },
    { id: 2, name: 'Spice', hsn: '0904', price: 1240, qty: 1 }
  ];
  var billed = pricing.computeTotals(items, 'SAVE10');
  var invoiced = invoice.computeInvoiceFigures(orderFixture({ items: items, coupon: 'SAVE10' }));

  assert.equal(billed.discount, 150);
  assert.equal(invoiced.discount, 150);
  assert.equal(invoiced.rows[0].gstPercent, 5);
  assert.equal(invoiced.rows[1].gstPercent, 12);
  assert.equal(invoiced.tax, billed.tax);
  assert.equal(invoiced.total, billed.total);
});

test('inventory allows selling exactly the last sellable unit and restores it on cancellation', function () {
  var products = [{ id: 1, name: 'Ghee', stock: 4, reserved: 3 }];
  var items = [{ id: 1, qty: 1 }];
  var db = {
    products: products,
    orders: [{ id: 1007, status: 'pending', items: items, paymentMode: 'cash', total: 0 }]
  };

  assert.equal(inventory.check(products, items).ok, true);
  assert.equal(inventory.check(products, [{ id: 1, qty: 1 }, { id: 1, qty: 1 }]).ok, false);
  inventory.reserve(products, items);
  assert.deepEqual(products[0], { id: 1, name: 'Ghee', stock: 3, reserved: 3 });
  assert.equal(orders.cancel(db, 1007, 'test cancellation').ok, true);
  assert.deepEqual(products[0], { id: 1, name: 'Ghee', stock: 4, reserved: 3 });
  assert.equal(orders.cancel(db, 1007).ok, false);
  assert.equal(products[0].stock, 4);
  assert.equal(inventory.check(products, [{ id: 1, qty: 2 }]).ok, false);
});

test('order history sorts DD/MM/YYYY dates newest first and filters date ranges correctly', function () {
  var db = { orders: [
    { id: 1001, date: '28/12/2021' },
    { id: 1004, date: '30/01/2022' },
    { id: 1008, date: '15/03/2022' }
  ] };

  assert.deepEqual(orders.list(db, {}).map(function (order) { return order.id; }), [1008, 1004, 1001]);
  assert.deepEqual(orders.list(db, { from: '2022-01-01', to: '2022-02-01' }).map(function (order) { return order.id; }), [1004]);
});

test('recording a string settlement amount adds numerically and keeps the customer balance accurate', function () {
  var db = {
    nextSettlementId: 1,
    customers: [{ id: 7, name: 'Meera Joshi', openingBalance: 0, totalBilled: 1232.01, totalSettled: 1200 }],
    settlements: []
  };
  var result = ledger.recordSettlement(db, 7, '500', 'cash');

  assert.equal(result.ok, true);
  assert.equal(result.customer.totalSettled, 1700);
  assert.equal(result.customer.balance, -467.99);
  assert.equal(result.settlement.amount, 500);
});

test('reconciliation marks matching invoice and ledger totals and GST as matched', function () {
  var order = orderFixture();
  var result = reports.getGstReconciliation({ orders: [order], products: [], customers: [] });

  assert.equal(result.mismatchCount, 0);
  assert.equal(result.rows[0].ledgerTax, 10);
  assert.equal(result.rows[0].invoiceTax, 10);
  assert.equal(result.rows[0].ledgerTotal, 210);
  assert.equal(result.rows[0].invoiceTotal, 210);
  assert.equal(result.rows[0].delta, 0);
  assert.equal(result.rows[0].matched, true);
});

test('rendered invoice shows billed figures without a reconciliation warning', function () {
  var html = invoice.render(orderFixture());

  assert.match(html, /CGST \+ SGST \(Total GST\)<\/td><td class="r">₹10\.00/);
  assert.match(html, /Invoice Total<\/td><td class="r">₹210\.00/);
  assert.doesNotMatch(html, /differs from Order Ledger recorded total/);
  assert.match(html, /GSTIN: 27AAAAA0000A1Z5/);
});
