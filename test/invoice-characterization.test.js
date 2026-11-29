'use strict';

var test = require('node:test');
var assert = require('node:assert/strict');
var pricing = require('../lib/pricing');
var invoice = require('../lib/invoice');
var orders = require('../lib/orders');
var reports = require('../lib/reports');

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

test('CURRENT BEHAVIOUR: order creation preserves caller supplied totals and line data in memory', function () {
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
