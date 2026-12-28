import React, { useEffect, useState, useCallback } from 'react';
import { useNavigate } from 'react-router-dom';
import AdminLayout from './AdminLayout';
import { adminExtendedAPI } from '../../api/client';
import { useAuth } from '../../shared/context/AuthContext';
import './AdminDashboard.css';
import './AdminStaff.css';

const ROLE_OPTIONS = [
  { key: 'admin', label: 'Msimamizi mkuu' },
  { key: 'support', label: 'Mhudumu wa msaada' },
  { key: 'content_moderator', label: 'Msimamizi wa maudhui' },
  { key: 'finance_officer', label: 'Afisa fedha' },
  { key: 'logistics', label: 'Afisa usafirishaji' },
];

const ROLE_LABELS = ROLE_OPTIONS.reduce((acc, r) => ({ ...acc, [r.key]: r.label }), {
  farmer: 'Mkulima', buyer: 'Mnunuzi', seller: 'Muuzaji', expert: 'Mtaalamu',
});

const TABS = [
  { id: 'staff', label: 'Wafanyakazi', icon: 'fas fa-user-tie' },
  { id: 'permissions', label: 'Ruhusa za Majukumu', icon: 'fas fa-user-lock' },
  { id: 'health', label: 'Afya ya Mfumo', icon: 'fas fa-heartbeat' },
];

const formatDate = (value) => {
  if (!value) return '-';
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return '-';
  return d.toLocaleDateString('sw-TZ', { day: '2-digit', month: 'short', year: 'numeric' });
};

const formatUptime = (seconds) => {
  const s = Number(seconds) || 0;
  const d = Math.floor(s / 86400);
  const h = Math.floor((s % 86400) / 3600);
  const m = Math.floor((s % 3600) / 60);
  if (d > 0) return `${d} siku ${h} saa`;
  if (h > 0) return `${h} saa ${m} dakika`;
  return `${m} dakika`;
};

const AdminStaff = () => {
  const { user, logout } = useAuth();
  const navigate = useNavigate();
  const [activeTab, setActiveTab] = useState('staff');
  const [toast, setToast] = useState(null);

  const [staff, setStaff] = useState([]);
  const [counts, setCounts] = useState({});
  const [loading, setLoading] = useState(true);
  const [showAdd, setShowAdd] = useState(false);
  const [saving, setSaving] = useState(false);
  const [form, setForm] = useState({ name: '', email: '', phone: '', password: '', role: 'support' });

  const [permData, setPermData] = useState(null);
  const [permDraft, setPermDraft] = useState({});
  const [permDirty, setPermDirty] = useState(false);
  const [permSaving, setPermSaving] = useState(false);

  const [health, setHealth] = useState(null);
  const [healthLoading, setHealthLoading] = useState(false);

  const isAdmin = user?.role === 'admin';

  const showToast = (msg, type = 'success') => {
    setToast({ msg, type });
    setTimeout(() => setToast(null), 4000);
  };

  const loadStaff = useCallback(async () => {
    setLoading(true);
    try {
      const res = await adminExtendedAPI.getStaff();
      setStaff(res.data?.staff || []);
      setCounts(res.data?.counts || {});
    } catch (err) {
      showToast(err.response?.data?.message || 'Imeshindikana kupakia wafanyakazi', 'error');
    } finally {
      setLoading(false);
    }
  }, []);

  const loadPermissions = useCallback(async () => {
    try {
      const res = await adminExtendedAPI.getPermissions();
      setPermData(res.data);
      setPermDraft(res.data?.permissions || {});
      setPermDirty(false);
    } catch (err) {
      showToast(err.response?.data?.message || 'Imeshindikana kupakia ruhusa', 'error');
    }
  }, []);

  const loadHealth = useCallback(async () => {
    setHealthLoading(true);
    try {
      const res = await adminExtendedAPI.getSystemHealth();
      setHealth(res.data);
    } catch (err) {
      showToast(err.response?.data?.message || 'Imeshindikana kupakia afya ya mfumo', 'error');
    } finally {
      setHealthLoading(false);
    }
  }, []);

  useEffect(() => {
    if (user && !isAdmin) navigate('/admin-dashboard');
  }, [user, isAdmin, navigate]);

  useEffect(() => {
    if (activeTab === 'staff') loadStaff();
    if (activeTab === 'permissions') loadPermissions();
    if (activeTab === 'health') loadHealth();
  }, [activeTab, loadStaff, loadPermissions, loadHealth]);

  const navSections = [
    {
      label: 'Usimamizi',
      links: [
        { id: 'dashboard', label: 'Dashibodi', icon: 'fas fa-chart-pie', onClick: () => navigate('/admin-dashboard') },
        { id: 'reports', label: 'Ripoti', icon: 'fas fa-chart-bar', onClick: () => navigate('/admin-reports') },
        ...TABS.map((tab) => ({
          id: tab.id,
          label: tab.label,
          icon: tab.icon,
          active: activeTab === tab.id,
          onClick: () => setActiveTab(tab.id),
        })),
      ],
    },
    {
      label: 'Akaunti',
      links: [
        { id: 'profile', label: 'Wasifu', icon: 'fas fa-user-cog', onClick: () => navigate('/profile') },
      ],
    },
  ];

  const handleCreate = async (e) => {
    e.preventDefault();
    if (!form.name || !form.email || !form.phone || !form.password) {
      showToast('Jaza taarifa zote muhimu', 'error');
      return;
    }
    if (form.password.length < 6) {
      showToast('Nenosiri liwe na herufi 6 au zaidi', 'error');
      return;
    }
    setSaving(true);
    try {
      const res = await adminExtendedAPI.createStaff(form);
      showToast(res.data?.message || 'Mfanyakazi ameongezwa');
      setShowAdd(false);
      setForm({ name: '', email: '', phone: '', password: '', role: 'support' });
      loadStaff();
    } catch (err) {
      showToast(err.response?.data?.message || 'Hitilafu imetokea', 'error');
    } finally {
      setSaving(false);
    }
  };

  const handleUpdate = async (member, patch, successMessage) => {
    try {
      const res = await adminExtendedAPI.updateStaff(member._id, patch);
      showToast(res.data?.message || successMessage);
      loadStaff();
    } catch (err) {
      showToast(err.response?.data?.message || 'Hitilafu imetokea', 'error');
    }
  };

  const togglePermission = (permission, role) => {
    if (role === 'admin') return;
    setPermDraft((prev) => {
      const current = prev[permission] || [];
      const next = current.includes(role)
        ? current.filter((r) => r !== role)
        : [...current, role];
      return { ...prev, [permission]: next };
    });
    setPermDirty(true);
  };

  const handleSavePermissions = async () => {
    setPermSaving(true);
    try {
      const res = await adminExtendedAPI.updatePermissions({ permissions: permDraft });
      setPermData((prev) => ({ ...prev, permissions: res.data?.permissions || permDraft, custom: Boolean(res.data?.custom) }));
      setPermDirty(false);
      showToast(res.data?.message || 'Ruhusa zimehifadhiwa');
    } catch (err) {
      showToast(err.response?.data?.message || 'Hitilafu imetokea', 'error');
    } finally {
      setPermSaving(false);
    }
  };

  const handleResetPermissions = async () => {
    if (!window.confirm('Una uhakika unataka kurejesha ruhusa zote kwenye chaguo la msingi?')) return;
    setPermSaving(true);
    try {
      const res = await adminExtendedAPI.updatePermissions({ reset: true });
      setPermData((prev) => ({ ...prev, permissions: res.data?.permissions || prev?.defaults || {}, custom: false }));
      setPermDraft(res.data?.permissions || {});
      setPermDirty(false);
      showToast(res.data?.message || 'Ruhusa zimerejeshwa');
    } catch (err) {
      showToast(err.response?.data?.message || 'Hitilafu imetokea', 'error');
    } finally {
      setPermSaving(false);
    }
  };

  const totalStaff = staff.length;
  const activeStaff = staff.filter((s) => s.isActive !== false).length;

  const renderStaff = () => (
    <div className="section-card">
      <div className="staff-toolbar">
        <h3 style={{ margin: 0 }}><i className="fas fa-user-tie"></i> Wafanyakazi wa Mfumo ({totalStaff})</h3>
        <div className="staff-toolbar-actions">
          <button className="btn btn-sm btn-outline" onClick={loadStaff}>
            <i className="fas fa-sync-alt"></i> Onyesha upya
          </button>
          <button className="btn btn-sm btn-primary" onClick={() => setShowAdd(true)}>
            <i className="fas fa-user-plus"></i> Ongeza Mfanyakazi
          </button>
        </div>
      </div>

      <div className="admin-stat-grid" style={{ marginBottom: 16 }}>
        {ROLE_OPTIONS.map((r) => (
          <div className="admin-stat-card" key={r.key}>
            <div className="admin-stat-content">
              <div className="admin-stat-value">{counts[r.key] || 0}</div>
              <div className="admin-stat-label">{r.label}</div>
            </div>
          </div>
        ))}
      </div>

      {loading ? (
        <div className="admin-loading">Inapakia wafanyakazi...</div>
      ) : staff.length === 0 ? (
        <p className="empty-state">Hakuna wafanyakazi bado.</p>
      ) : (
        <div className="users-table-container">
          <table className="users-table staff-table">
            <thead>
              <tr>
                <th>Jina</th>
                <th>Mawasiliano</th>
                <th>Jukumu</th>
                <th>Hali</th>
                <th>Alijiunga</th>
                <th>Vitendo</th>
              </tr>
            </thead>
            <tbody>
              {staff.map((member) => {
                const isSelf = member._id === user?._id;
                const active = member.isActive !== false;
                return (
                  <tr key={member._id}>
                    <td>
                      <strong>{member.name}</strong>{isSelf && <span style={{ marginLeft: 6, fontSize: 11, color: '#6b7280' }}>(wewe)</span>}
                    </td>
                    <td>
                      <div>{member.email}</div>
                      <div style={{ fontSize: 12, color: '#6b7280' }}>{member.phone || '-'}</div>
                    </td>
                    <td>
                      <span className={`staff-role-pill role-${member.role}`}>{ROLE_LABELS[member.role] || member.role}</span>
                    </td>
                    <td>
                      <span className={`staff-status ${active ? 'active' : 'inactive'}`}>
                        <i className={`fas ${active ? 'fa-circle-check' : 'fa-circle-xmark'}`}></i>
                        {active ? 'Hai' : 'Imesimamishwa'}
                      </span>
                    </td>
                    <td>{formatDate(member.createdAt)}</td>
                    <td>
                      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
                        <select
                          value={member.role}
                          disabled={isSelf}
                          title={isSelf ? 'Huwezi kubadilisha jukumu lako mwenyewe' : 'Badilisha jukumu'}
                          onChange={(e) => handleUpdate(member, { role: e.target.value }, 'Jukumu limebadilishwa')}
                        >
                          {ROLE_OPTIONS.map((r) => (
                            <option key={r.key} value={r.key}>{r.label}</option>
                          ))}
                        </select>
                        <button
                          className={`btn btn-sm ${active ? 'btn-outline' : 'btn-primary'}`}
                          disabled={isSelf}
                          title={isSelf ? 'Huwezi kusimamisha akaunti yako mwenyewe' : ''}
                          onClick={() => handleUpdate(member, { isActive: !active }, active ? 'Mfanyakazi amesimamishwa' : 'Mfanyakazi amewashwa')}
                        >
                          <i className={`fas ${active ? 'fa-user-slash' : 'fa-user-check'}`}></i>
                          {active ? 'Simamisha' : 'Washa'}
                        </button>
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}

      <p style={{ marginTop: 12, fontSize: 12, color: '#6b7280' }}>
        Wafanyakazi hai: {activeStaff} kati ya {totalStaff}. Mabadiliko yote ya wafanyakazi yanarekodiwa kwenye rodi za ukaguzi.
      </p>
    </div>
  );

  const renderPermissions = () => {
    if (!permData) return <div className="admin-loading">Inapakia ruhusa...</div>;
    const roles = (permData.staffRoles || ROLE_OPTIONS.map((r) => r.key));
    const labels = permData.labels || {};
    const all = permData.allPermissions || Object.keys(permData.permissions || {});
    return (
      <div className="section-card">
        <div className="staff-toolbar">
          <h3 style={{ margin: 0 }}><i className="fas fa-user-lock"></i> Ruhusa za Majukumu ya Wafanyakazi</h3>
          <div className="staff-toolbar-actions">
            <button className="btn btn-sm btn-outline" onClick={handleResetPermissions} disabled={permSaving}>
              <i className="fas fa-rotate-left"></i> Rejesha chaguo la msingi
            </button>
            <button className="btn btn-sm btn-primary" onClick={handleSavePermissions} disabled={permSaving || !permDirty}>
              <i className="fas fa-save"></i> {permSaving ? 'Inahifadhi...' : 'Hifadhi Ruhusa'}
            </button>
          </div>
        </div>
        <p style={{ fontSize: 13, color: '#4b5563', marginTop: 0 }}>
          Weka alama kwenye kisanduku ili kumpa jukumu hilo ruhusa. Msimamizi mkuu (admin) huwa na ruhusa zote na hawezi kuondolewa.
          {permData.custom ? ' Ruhusa za sasa zimebadilishwa na msimamizi.' : ' Ruhusa za sasa ni chaguo la msingi.'}
        </p>
        <div className="perm-matrix-wrap">
          <table className="perm-matrix">
            <thead>
              <tr>
                <th>Ruhusa</th>
                {roles.map((role) => (
                  <th key={role}>{ROLE_LABELS[role] || role}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {all.map((permission) => {
                const allowed = permDraft[permission] || [];
                return (
                  <tr key={permission}>
                    <td>
                      {labels[permission] || permission}
                      <span className="perm-key">{permission}</span>
                    </td>
                    {roles.map((role) => (
                      <td key={role}>
                        <input
                          type="checkbox"
                          checked={role === 'admin' ? true : allowed.includes(role)}
                          disabled={role === 'admin'}
                          onChange={() => togglePermission(permission, role)}
                          aria-label={`${labels[permission] || permission} - ${ROLE_LABELS[role] || role}`}
                        />
                      </td>
                    ))}
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </div>
    );
  };

  const renderHealth = () => (
    <div className="section-card">
      <div className="staff-toolbar">
        <h3 style={{ margin: 0 }}><i className="fas fa-heartbeat"></i> Afya ya Mfumo</h3>
        <div className="staff-toolbar-actions">
          <button className="btn btn-sm btn-outline" onClick={loadHealth} disabled={healthLoading}>
            <i className="fas fa-sync-alt"></i> {healthLoading ? 'Inakagua...' : 'Kagua tena'}
          </button>
        </div>
      </div>
      {!health ? (
        <div className="admin-loading">Inapakia taarifa za mfumo...</div>
      ) : (
        <>
          <p style={{ marginTop: 0 }}>
            <span className={`health-badge ${health.status === 'healthy' ? 'ok' : 'bad'}`}>
              <i className={`fas ${health.status === 'healthy' ? 'fa-circle-check' : 'fa-triangle-exclamation'}`}></i>
              {health.status === 'healthy' ? 'Mfumo uko sawa' : 'Kuna tatizo'}
            </span>
          </p>
          <div className="health-grid">
            <div className="health-card">
              <h4>Hifadhidata (MongoDB)</h4>
              <div className="health-value">{health.database?.state || '-'}</div>
              <div className="health-sub">{health.database?.name || '-'} @ {health.database?.host || '-'}</div>
            </div>
            <div className="health-card">
              <h4>Muda wa uendeshaji</h4>
              <div className="health-value">{formatUptime(health.server?.uptimeSeconds)}</div>
              <div className="health-sub">Mazingira: {health.server?.environment || '-'}</div>
            </div>
            <div className="health-card">
              <h4>Kumbukumbu (RAM)</h4>
              <div className="health-value">{health.server?.memoryRssMb ?? 0} MB</div>
              <div className="health-sub">Heap: {health.server?.memoryHeapMb ?? 0} MB</div>
            </div>
            <div className="health-card">
              <h4>Seva</h4>
              <div className="health-value">{health.server?.nodeVersion || '-'}</div>
              <div className="health-sub">Imekaguliwa: {health.checkedAt ? new Date(health.checkedAt).toLocaleString('sw-TZ') : '-'}</div>
            </div>
          </div>
        </>
      )}
    </div>
  );

  return (
    <>
      <AdminLayout
        user={user}
        roleLabel="Admin"
        roleIcon="fas fa-user-shield"
        pageTitle="Usimamizi wa Wafanyakazi & Mfumo"
        subtitle="Wafanyakazi, ruhusa za majukumu na afya ya mfumo"
        navSections={navSections}
        onLogout={logout}
      >
        {activeTab === 'staff' && renderStaff()}
        {activeTab === 'permissions' && renderPermissions()}
        {activeTab === 'health' && renderHealth()}
      </AdminLayout>

      {showAdd && (
        <div className="modal-overlay">
          <div className="modal">
            <div className="modal-header">
              <h3>Ongeza Mfanyakazi Mpya</h3>
              <button className="close-btn" onClick={() => setShowAdd(false)}><i className="fas fa-times"></i></button>
            </div>
            <form onSubmit={handleCreate} className="modal-body">
              <div className="form-grid">
                <div className="form-group">
                  <label>Jina Kamili *</label>
                  <input type="text" value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} required placeholder="Mf. Asha Mwakyusa" />
                </div>
                <div className="form-group">
                  <label>Barua Pepe *</label>
                  <input type="email" value={form.email} onChange={(e) => setForm({ ...form, email: e.target.value })} required placeholder="asha@katavie-kilimo.co.tz" />
                </div>
                <div className="form-group">
                  <label>Simu *</label>
                  <input type="text" value={form.phone} onChange={(e) => setForm({ ...form, phone: e.target.value })} required placeholder="+255..." />
                </div>
                <div className="form-group">
                  <label>Nenosiri la awali *</label>
                  <input type="password" value={form.password} onChange={(e) => setForm({ ...form, password: e.target.value })} required minLength={6} placeholder="Angalau herufi 6" />
                </div>
                <div className="form-group">
                  <label>Jukumu *</label>
                  <select value={form.role} onChange={(e) => setForm({ ...form, role: e.target.value })}>
                    {ROLE_OPTIONS.map((r) => (
                      <option key={r.key} value={r.key}>{r.label}</option>
                    ))}
                  </select>
                </div>
              </div>
              <div className="modal-actions">
                <button type="button" className="btn btn-outline" onClick={() => setShowAdd(false)}>Ghairi</button>
                <button type="submit" className="btn btn-primary" disabled={saving}>
                  <i className="fas fa-save"></i> {saving ? 'Inahifadhi...' : 'Hifadhi Mfanyakazi'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {toast && (
        <div className={`admin-toast toast-${toast.type}`}>
          <i className={`fas ${toast.type === 'success' ? 'fa-check-circle' : 'fa-exclamation-circle'}`}></i>
          {toast.msg}
        </div>
      )}
    </>
  );
};

export default AdminStaff;
