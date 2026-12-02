import { useEffect } from 'react';
import { bootBhxhApp } from './bhxhClient.js';

export default function App() {
  useEffect(() => {
    bootBhxhApp();
  }, []);

  return (
    <>
      <header className="topbar">
        <div className="brand">
          Quản lý BHXH<small id="ctyName"></small>
        </div>
        <nav id="nav"></nav>
        <button
          className="btn sm no-print"
          style={{
            background: 'transparent',
            borderColor: 'rgba(255,255,255,.4)',
            color: '#fff',
          }}
          title="Đọc lại toàn bộ dữ liệu từ máy chủ"
          onClick={() => (window as unknown as { refreshDanhMuc?: () => void }).refreshDanhMuc?.()}
        >
          🔄 Làm mới dữ liệu
        </button>
        <div className="userbox" id="userBox"></div>
      </header>

      <main id="view">
        <div className="card">Đang tải dữ liệu…</div>
      </main>

      <div id="modal" className="modal hidden">
        <div className="modal-card">
          <div className="modal-head">
            <h3 id="modalTitle"></h3>
            <button
              className="icon"
              onClick={() => (window as unknown as { closeModal?: () => void }).closeModal?.()}
              title="Đóng"
            >
              ✕
            </button>
          </div>
          <div id="modalBody"></div>
        </div>
      </div>

      <div id="confirmModal" className="modal hidden" style={{ zIndex: 55 }}>
        <div className="modal-card" style={{ width: 'min(480px, 100%)' }}>
          <div className="modal-head">
            <h3>Xác nhận thao tác</h3>
            <button className="icon" id="confirmCloseBtn" title="Đóng">
              ✕
            </button>
          </div>
          <div className="modal-body">
            <div id="confirmBody" className="confirm-msg"></div>
          </div>
          <div className="modal-foot">
            <button className="btn" id="confirmCancelBtn">
              Hủy
            </button>
            <button className="btn pri" id="confirmOkBtn">
              Xác nhận
            </button>
          </div>
        </div>
      </div>

      <div id="busy">
        <div className="spinner"></div>
      </div>
      <div id="toast"></div>
    </>
  );
}
