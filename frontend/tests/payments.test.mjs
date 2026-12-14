import assert from 'node:assert/strict';
import test from 'node:test';
import { approvalUrl, paymentSettings } from '../src/lib/payments.ts';

const id = 'a2ef2d4d-6a38-4a05-aa23-f1d3d4c97061';
const record = { bankIntentId: id, paymentState: 'AwaitingApproval', status: 'PendingPayment', paymentMode: 'hosted' };

test('builds one fixed Bank URL with an intent ID only', () => {
  const settings = paymentSettings('hosted', 'https://bank.example');
  assert.equal(approvalUrl(settings, { ...record, approvalUrl: 'https://wrong.example' }),
    'https://bank.example/approve-payment?id=' + id);
  assert.equal(approvalUrl(paymentSettings('hosted'), record), 'http://localhost:8081/approve-payment?id=' + id);
});

test('rejects unapproved origins and injected intent IDs', () => {
  for (const origin of ['http://bank.example', 'https://u:p@bank.example', 'https://bank.example/path',
    'https://bank.example?return=override', 'https://bank.example#hash', 'javascript:alert(1)']) {
    assert.throws(() => paymentSettings('hosted', origin));
  }
  for (const bankIntentId of ['', null, id + '&return=https://example.com', '/foo', '00000000-0000-0000-0000-000000000000']) {
    assert.equal(approvalUrl(paymentSettings('hosted'), { ...record, bankIntentId }), null);
  }
});

test('suppresses consent for bundled, expired or settled records', () => {
  assert.equal(approvalUrl(paymentSettings(undefined), record), null);
  assert.equal(approvalUrl(paymentSettings('hosted'), { ...record, paymentMode: 'bundled' }), null);
  for (const paymentState of ['Settled', 'Expired', 'Declined', 'Failed']) {
    assert.equal(approvalUrl(paymentSettings('hosted'), { ...record, paymentState }), null);
  }
  assert.equal(approvalUrl(paymentSettings('hosted'), { ...record, status: 'Cancelled' }), null);
});

test('unconfigured hosted checkout cannot generate an approval link', () => {
  const settings = paymentSettings('hosted', 'https://bank.example', false);
  assert.equal(settings.paymentsConfigured, false);
  assert.equal(approvalUrl(settings, record), null);
  assert.throws(() => paymentSettings('hosted', 'https://bank.example', 'true'));
});
