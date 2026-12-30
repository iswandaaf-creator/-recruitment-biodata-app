import { apiRequest } from '../lib/api';
import {
  INITIAL_APPROVALS,
  INITIAL_ATTENDANCE_DEVICES,
  INITIAL_CANDIDATES,
  INITIAL_CCTV_STREAMS,
  INITIAL_COMPANIES,
  INITIAL_EMPLOYEES,
  INITIAL_HR_MEMOS,
  INITIAL_IT_EXPENSES,
  INITIAL_MAIL_LOGS,
  INITIAL_TICKETS,
  INITIAL_USERS
} from '../data/portalData';

export const DATA_MODE = import.meta.env.VITE_API_MODE || 'api';

export const MIGRATION_ENDPOINTS = [
  { module: 'Auth, Session & CSRF', reactRoute: '/app/login', apiEndpoint: 'GET /api/auth/me, POST /api/auth/login', status: 'Terhubung' },
  { module: 'Bootstrap SQLite Workspace', reactRoute: '/app/*', apiEndpoint: 'GET /api/react/bootstrap', status: 'Terhubung' },
  { module: 'Kandidat & Status Seleksi', reactRoute: '/app/candidates', apiEndpoint: 'POST /api/react/candidates/:id/status, /api/submit', status: 'Terhubung' },
  { module: 'PO, BA & Surat Tugas', reactRoute: '/app/operations', apiEndpoint: '/api/operasional/po/status/:id, /submit', status: 'Terhubung' },
  { module: 'Tiket Maintenance', reactRoute: '/app/tickets', apiEndpoint: '/api/tickets/create, /:id/start, /:id/close', status: 'Terhubung' },
  { module: 'Absensi & Sync Mesin', reactRoute: '/app/attendance', apiEndpoint: 'POST /api/attendapp/sync', status: 'Terhubung' },
  { module: 'Perusahaan & Outlet', reactRoute: '/app/companies', apiEndpoint: 'GET/POST /api/companies', status: 'Terhubung' },
  { module: 'User & Approval RBAC', reactRoute: '/app/users', apiEndpoint: 'POST /api/react/users/:id/approve', status: 'Terhubung' },
  { module: 'Export Excel & PDF (Asli)', reactRoute: '/app/candidates, /app/operations', apiEndpoint: '/api/export/*, /api/operasional/*/export/*', status: 'Terhubung' }
];

export const portalApi = {
  async login(username, password) {
    if (DATA_MODE === 'api') {
      return apiRequest('/api/auth/login', {
        method: 'POST',
        body: JSON.stringify({ username, password })
      });
    }
    return {
      success: true,
      user: {
        id: 1,
        username: username.trim(),
        nama: username.trim() === 'superadmin' ? 'Nanda (Super Admin)' : username.trim(),
        role: 'superadmin'
      }
    };
  },

  async logout() {
    if (DATA_MODE === 'api') {
      return apiRequest('/api/auth/logout', { method: 'POST' });
    }
    return { success: true };
  },

  async loadInitialWorkspace() {
    if (DATA_MODE === 'api') {
      const data = await apiRequest('/api/react/bootstrap');
      return {
        user: data.user,
        companies: data.companies || [],
        candidates: data.candidates || [],
        hrMemos: data.hrMemos || [],
        employees: data.employees || [],
        attendanceTimeline: data.attendanceTimeline || [],
        devices: data.devices || [],
        approvals: data.approvals || [],
        itExpenses: data.itExpenses || [],
        tickets: data.tickets || [],
        cctvStreams: INITIAL_CCTV_STREAMS,
        mailLogs: data.mailLogs || [],
        users: data.users || []
      };
    }

    return {
      user: {
        id: 1,
        username: 'superadmin',
        nama: 'Nanda (Super Admin)',
        role: 'superadmin',
        outlet: 'KOV Head Office'
      },
      companies: INITIAL_COMPANIES,
      candidates: INITIAL_CANDIDATES,
      hrMemos: INITIAL_HR_MEMOS,
      employees: INITIAL_EMPLOYEES,
      devices: INITIAL_ATTENDANCE_DEVICES,
      approvals: INITIAL_APPROVALS,
      itExpenses: INITIAL_IT_EXPENSES,
      tickets: INITIAL_TICKETS,
      cctvStreams: INITIAL_CCTV_STREAMS,
      mailLogs: INITIAL_MAIL_LOGS,
      users: INITIAL_USERS
    };
  },

  async updateCandidateStatus(id, status) {
    if (DATA_MODE === 'api') {
      return apiRequest(`/api/react/candidates/${id}/status`, {
        method: 'POST',
        body: JSON.stringify({ status })
      });
    }
    return { success: true, id, status };
  },

  async updateApprovalStatus(item, nextStatus) {
    if (DATA_MODE === 'api' && item?.kind === 'Purchase Order' && item?.rawId) {
      const mapped = nextStatus === 'Disetujui' ? 'Approved' : nextStatus === 'Ditolak' ? 'Rejected' : 'Pending';
      return apiRequest(`/api/operasional/po/status/${item.rawId}`, {
        method: 'POST',
        body: JSON.stringify({ status_po: mapped })
      });
    }
    return { success: true };
  },

  async updateTicketStatus(ticket, nextStatus) {
    if (DATA_MODE === 'api' && ticket?.rawId) {
      if (nextStatus === 'Proses') {
        return apiRequest(`/api/tickets/${ticket.rawId}/start`, { method: 'POST', body: '{}' });
      }
      if (nextStatus === 'Selesai') {
        return apiRequest(`/api/tickets/${ticket.rawId}/close`, { method: 'POST', body: '{}' });
      }
    }
    return { success: true };
  },

  async syncDevices() {
    if (DATA_MODE === 'api') {
      return apiRequest('/api/attendapp/sync', { method: 'POST', body: '{}' });
    }
    return { success: true };
  },

  async createCompany(payload) {
    if (DATA_MODE === 'api') {
      return apiRequest('/api/companies', {
        method: 'POST',
        body: JSON.stringify(payload)
      });
    }
    return {
      success: true,
      company: { ...payload, id: Date.now(), status: 'Aktif', staff_count: 1 }
    };
  },

  async approveUser(id) {
    if (DATA_MODE === 'api') {
      return apiRequest(`/api/react/users/${id}/approve`, { method: 'POST', body: '{}' });
    }
    return { success: true, id };
  }
};
