const test = require('node:test');
const assert = require('node:assert/strict');
const db = require('../db');
const {
  createSelfieLog,
  listSelfieLogs,
  deleteSelfieLog
} = require('../services/selfieAttendanceService');
const {
  createTicket,
  assignTicket,
  listTicketsForUser,
  canUserViewTicket,
  startTicket,
  closeTicket
} = require('../services/ticketService');

const SAMPLE_PNG = 'data:image/png;base64,' + Buffer.concat([
  Buffer.from('89504e470d0a1a0a0000000d4948445200000001000000010802000000907753de', 'hex'),
  Buffer.from('0000000c4944415408d763f8cfc000000301010018dd8db00000000049454e44ae426082', 'hex'),
  Buffer.alloc(60, 0)
]).toString('base64');

test('account data isolation (non-superadmin vs superadmin)', async (t) => {
  await t.test('selfie logs are isolated per account unless superadmin queries all', async () => {
    const logA = await createSelfieLog({
      nama_karyawan: 'Akun A',
      outlet: 'KOV Heritage',
      status_absen: 'Check-In',
      foto_selfie: SAMPLE_PNG
    }, { id: 9101, username: 'iso_user_a', nama: 'Akun A' });

    const logB = await createSelfieLog({
      nama_karyawan: 'Akun B',
      outlet: 'WHIMS Solo',
      status_absen: 'Check-In',
      foto_selfie: SAMPLE_PNG
    }, { id: 9102, username: 'iso_user_b', nama: 'Akun B' });

    try {
      const listA = await listSelfieLogs({ limit: 50, userId: 9101, username: 'iso_user_a' });
      const listB = await listSelfieLogs({ limit: 50, userId: 9102, username: 'iso_user_b' });
      const listSuper = await listSelfieLogs({ limit: 50 });

      assert.ok(listA.some((r) => r.id === logA.id));
      assert.ok(!listA.some((r) => r.id === logB.id));
      assert.ok(listB.some((r) => r.id === logB.id));
      assert.ok(!listB.some((r) => r.id === logA.id));
      assert.ok(listSuper.some((r) => r.id === logA.id));
      assert.ok(listSuper.some((r) => r.id === logB.id));
    } finally {
      await deleteSelfieLog(logA.id);
      await deleteSelfieLog(logB.id);
    }
  });

  await t.test('tickets are isolated per account/assignee except superadmin', () => {
    const userA = { id: 9201, username: 'ops_a', nama: 'Ops A', role: 'operasional', nama_outlet: '' };
    const userB = { id: 9202, username: 'ops_b', nama: 'Ops B', role: 'operasional', nama_outlet: '' };
    const superUser = { id: 1, username: 'admin', nama: 'Super Admin', role: 'superadmin' };
    const techUserA = { id: 3, username: 'it', nama: 'Staff Khusus IT', role: 'it' };
    const techUserB = { id: 9203, username: 'it_other', nama: 'IT Lain', role: 'it' };

    const tktA = createTicket({
      outlet: 'KOV Heritage',
      kategori: 'Gangguan',
      target_divisi: 'IT',
      judul: 'Printer Kasir A',
      foto_awal: SAMPLE_PNG,
      auto_assign: false
    }, userA);

    const tktB = createTicket({
      outlet: 'WHIMS Solo',
      kategori: 'Gangguan',
      target_divisi: 'IT',
      judul: 'Printer Kasir B',
      foto_awal: SAMPLE_PNG,
      auto_assign: false
    }, userB);

    try {
      // Operasional A only sees tktA, Operasional B only sees tktB, Superadmin sees both
      const opsAList = listTicketsForUser(userA, { limit: 50 });
      const opsBList = listTicketsForUser(userB, { limit: 50 });
      const superList = listTicketsForUser(superUser, { limit: 50 });

      assert.ok(opsAList.some((t) => t.id === tktA.id));
      assert.ok(!opsAList.some((t) => t.id === tktB.id));
      assert.ok(opsBList.some((t) => t.id === tktB.id));
      assert.ok(!opsBList.some((t) => t.id === tktA.id));
      assert.ok(superList.some((t) => t.id === tktA.id));
      assert.ok(superList.some((t) => t.id === tktB.id));

      assert.equal(canUserViewTicket(userA, tktB), false);
      assert.equal(canUserViewTicket(superUser, tktB), true);

      // Assign tktA specifically to techUserA (id: 3)
      assignTicket(tktA.id, 3, superUser);
      const assignedTktA = db.sqlite.prepare('SELECT * FROM tickets WHERE id = ?').get(tktA.id);

      // techUserB must NOT see or hijack tktA once assigned to techUserA
      const techBList = listTicketsForUser(techUserB, { limit: 50 });
      assert.ok(!techBList.some((t) => t.id === tktA.id));
      assert.equal(canUserViewTicket(techUserB, assignedTktA), false);
      assert.throws(() => startTicket(tktA.id, techUserB), /sudah ditugaskan ke teknisi lain/);
      assert.throws(() => closeTicket(tktA.id, { foto_penyelesaian: SAMPLE_PNG }, techUserB), /sudah ditugaskan ke teknisi lain/);

      // techUserA CAN see it
      const techAList = listTicketsForUser(techUserA, { limit: 50 });
      assert.ok(techAList.some((t) => t.id === tktA.id));
    } finally {
      db.sqlite.prepare('DELETE FROM tickets WHERE id IN (?, ?)').run(tktA.id, tktB.id);
    }
  });
});
