const test = require('node:test');
const assert = require('node:assert/strict');
const {
  getTicketPermissions,
  createTicket,
  assignTicket,
  closeTicket
} = require('./ticketService');
const db = require('../db');

const SAMPLE_PNG = 'data:image/png;base64,' + Buffer.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
  ...new Array(110).fill(0x00)
]).toString('base64');

test('ticketService', async (t) => {
  await t.test('enforces role permissions for opening, managing, and handling tickets', () => {
    assert.equal(getTicketPermissions({ role: 'karyawan' }).hasTicketAccess, false);
    assert.equal(getTicketPermissions({ role: 'head' }).canOpenTicket, true);
    assert.equal(getTicketPermissions({ role: 'leader' }).canOpenTicket, true);
    assert.equal(getTicketPermissions({ role: 'fat' }).canOpenTicket, true);
    assert.equal(getTicketPermissions({ role: 'hr' }).canOpenTicket, true);
    assert.equal(getTicketPermissions({ role: 'manager_me' }).canManageTicket, true);
    assert.equal(getTicketPermissions({ role: 'general_manager' }).canManageTicket, true);
    assert.equal(getTicketPermissions({ role: 'engineer' }).canHandleTicket, true);
    assert.equal(getTicketPermissions({ role: 'it' }).canHandleTicket, true);
    assert.equal(getTicketPermissions({ role: 'admin_lv2' }).canApproveAccounts, true);
  });

  await t.test('auto-routes IT tickets to IT and requires completion photo before closing', () => {
    assert.throws(() => createTicket({
      outlet: 'KOV Motion Soeta',
      kategori: 'Gangguan',
      target_divisi: 'IT',
      judul: 'WiFi Kasir Putus'
    }, { id: 999, username: 'head.test', nama: 'Head Test', role: 'head' }), /Foto kondisi awal/);

    const tkt = createTicket({
      outlet: 'KOV Motion Soeta',
      kategori: 'Gangguan',
      target_divisi: 'IT',
      judul: 'WiFi Kasir Putus',
      foto_awal: SAMPLE_PNG,
      auto_assign: true
    }, { id: 999, username: 'head.test', nama: 'Head Test', role: 'head' });

    assert.equal(tkt.target_divisi, 'IT');
    assert.equal(tkt.status, 'On Process');

    assert.throws(() => closeTicket(tkt.id, { catatan_penyelesaian: 'Done' }, { id: 3, username: 'it', role: 'it' }), /Foto laporan penyelesaian wajib/);

    const closed = closeTicket(tkt.id, { foto_penyelesaian: SAMPLE_PNG, catatan_penyelesaian: 'Router restarted' }, { id: 3, username: 'it', role: 'it' });
    assert.equal(closed.status, 'Closed');
    assert.ok(closed.foto_penyelesaian);

    db.sqlite.prepare('DELETE FROM tickets WHERE id = ?').run(tkt.id);
  });

  await t.test('allows Manager ME to assign Engineer ticket and blocks non-managers', () => {
    const tkt = createTicket({
      outlet: 'WHIMS Solo',
      kategori: 'Perbaikan',
      target_divisi: 'Engineer',
      judul: 'Mesin Espresso Bocor',
      foto_awal: SAMPLE_PNG,
      auto_assign: false
    }, { id: 998, username: 'ops.test', nama: 'Ops Test', role: 'operasional' });

    assert.equal(tkt.status, 'Open');
    assert.throws(() => assignTicket(tkt.id, 3, { role: 'head' }), /Akses ditolak/);

    db.sqlite.prepare('DELETE FROM tickets WHERE id = ?').run(tkt.id);
  });
});
