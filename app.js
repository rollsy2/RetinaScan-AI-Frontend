/* =====================================================
   RetinaScan AI — application logic (refactored)
   ===================================================== */

const API = "https://retinascan-ai-backend-production.up.railway.app";

// ── State ─────────────────────────────────────
let allPatients = [];
let currentPatient = null;
let currentRecord = null;
let stagedFiles = [];
let scanContext = null;
let chatHistory = [];
let editMode = false;
let chatBusy = false;
let pendingPatientSwitch = false;

// ── Boot ──────────────────────────────────────
document.addEventListener("DOMContentLoaded", () => {
  // Ensure edit actions start hidden even if HTML attr gets stripped
  const editActions = document.getElementById("editActions");
  if (editActions) editActions.hidden = true;
  bindEvents();
  loadPatients();
});

// ── Global form/submit guard ──────────────────
// Defensive: prevent any default submit reload across the page.
document.addEventListener(
  "submit",
  (e) => {
    e.preventDefault();
    console.warn("[guard] intercepted submit event on", e.target);
  },
  true,
);

// Belt-and-suspenders: also catch click on anything that *would* be type=submit
document.addEventListener(
  "click",
  (e) => {
    const btn = e.target.closest('button:not([type]), button[type="submit"]');
    if (btn && !btn.dataset.allowSubmit) {
      // Default-safe: any ambiguous button gets preventDefault.
      // Our handlers above still run because they're attached in bubbling phase.
      e.preventDefault();
    }
  },
  true,
);

// ── Event bindings (single delegated source of truth) ──
function bindEvents() {
  // Theme
  document.getElementById("themeToggle").addEventListener("click", toggleTheme);

  // Sidebar drawer (mobile)
  const hamburger = document.getElementById("hamburgerBtn");
  const sidebar = document.getElementById("sidebar");
  const backdrop = document.getElementById("sidebarBackdrop");
  const sidebarClose = document.getElementById("sidebarCloseBtn");
  const browseBtn = document.getElementById("browseBtn");

  if (hamburger) hamburger.addEventListener("click", openSidebar);
  if (sidebarClose) sidebarClose.addEventListener("click", closeSidebar);
  if (backdrop) backdrop.addEventListener("click", closeSidebar);
  if (browseBtn) browseBtn.addEventListener("click", openSidebar);

  // New patient
  document
    .getElementById("newPatientBtn")
    .addEventListener("click", () => {
      openNewPatientModal();
      closeSidebar();
    });
  document
    .getElementById("npCancelBtn")
    .addEventListener("click", closeNewPatientModal);
  document
    .getElementById("closePatientScanModal")
    .addEventListener("click", closePatientScanModal);
  document
    .getElementById("npCreateBtn")
    .addEventListener("click", createPatient);

  // Tabs (delegated)
  document.querySelectorAll(".tab-btn").forEach((btn) => {
    btn.addEventListener("click", () => switchTab(btn.dataset.tab));
  });

  // Edit
  document
    .getElementById("editToggleBtn")
    .addEventListener("click", () => toggleEditMode());
  document
    .getElementById("editCancelBtn")
    .addEventListener("click", () => cancelEdit());
  document
    .getElementById("saveBtn")
    .addEventListener("click", savePatientEdits);

  // Search (debounced)
  const searchInput = document.getElementById("searchInput");
  let searchTimer = null;
  searchInput.addEventListener("input", () => {
    clearTimeout(searchTimer);
    searchTimer = setTimeout(filterPatients, 120);
  });

  // Patient list clicks (delegated)
  document.getElementById("patientList").addEventListener("click", (e) => {
    const item = e.target.closest(".pt-item");
    if (!item) return;
    const id = parseInt(item.dataset.id, 10);
    if (!Number.isNaN(id)) {
      selectPatient(id);
      // On mobile, close the drawer after selecting a patient
      if (window.matchMedia("(max-width: 768px)").matches) {
        closeSidebar();
      }
    }
  });

  // Chat
  document
    .getElementById("uploadImgBtn")
    .addEventListener("click", () =>
      document.getElementById("fileInput").click(),
    );
  document.getElementById("fileInput").addEventListener("change", stageFiles);
  document.getElementById("chatSendBtn").addEventListener("click", sendChat);

  const chatInput = document.getElementById("chatInput");
  chatInput.addEventListener("input", () => {
    autoResizeTextarea(chatInput);
    enableChatSend();
  });
  chatInput.addEventListener("keydown", handleChatKey);

  // Modal: close on overlay click & Escape
  document.getElementById("newPatientModal").addEventListener("click", (e) => {
    if (e.target.id === "newPatientModal") closeNewPatientModal();
  });

  document.getElementById("confirmModal").addEventListener("click", (e) => {
    if (e.target.id === "confirmModal") closeConfirm(false);
  });

  // Staged thumbnails: delegated remove
  document.getElementById("stagedThumbs").addEventListener("click", (e) => {
    const btn = e.target.closest(".staged-remove-btn");
    if (!btn) return;
    const i = parseInt(btn.dataset.idx, 10);
    if (!Number.isNaN(i)) removeStaged(i);
  });

  // Chat messages: delegated result tab clicks
  document.getElementById("chatMessages").addEventListener("click", (e) => {
    const tab = e.target.closest(".src-tab");
    if (!tab) return;
    const idx = parseInt(tab.dataset.idx, 10);
    if (!Number.isNaN(idx)) showResultTab(tab, idx);
  });

  // Confirm dialog buttons
  document
    .getElementById("confirmCancelBtn")
    .addEventListener("click", () => closeConfirm(false));
  document
    .getElementById("confirmOkBtn")
    .addEventListener("click", () => closeConfirm(true));

  // Global keyboard shortcuts
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape") {
      if (document.getElementById("confirmModal").classList.contains("open")) {
        closeConfirm(false);
        return;
      }
      if (
        document.getElementById("newPatientModal").classList.contains("open")
      ) {
        closeNewPatientModal();
        return;
      }
      if (
        document.getElementById("patientScanModal").classList.contains("open")
      ) {
        closePatientScanModal();
        return;
      }
      // Close sidebar on mobile
      if (sidebar && sidebar.classList.contains("open")) {
        closeSidebar();
        return;
      }
      if (editMode) cancelEdit();
    }

    // Ctrl/Cmd + K → focus search
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "k") {
      e.preventDefault();
      document.getElementById("searchInput").focus();
    }
  });
}

// ── Sidebar drawer ───────────────────────────
function openSidebar() {
  const sidebar = document.getElementById("sidebar");
  const backdrop = document.getElementById("sidebarBackdrop");
  if (sidebar) sidebar.classList.add("open");
  if (backdrop) {
    backdrop.classList.add("open");
    backdrop.setAttribute("aria-hidden", "false");
  }
  // Prevent body scroll while drawer is open
  document.body.style.overflow = "hidden";
}

function closeSidebar() {
  const sidebar = document.getElementById("sidebar");
  const backdrop = document.getElementById("sidebarBackdrop");
  if (sidebar) sidebar.classList.remove("open");
  if (backdrop) {
    backdrop.classList.remove("open");
    backdrop.setAttribute("aria-hidden", "true");
  }
  document.body.style.overflow = "";
}

// ── Theme ─────────────────────────────────────
function getTheme() {
  return document.documentElement.classList.contains("dark") ? "dark" : "light";
}

function setTheme(theme) {
  document.documentElement.classList.toggle("dark", theme === "dark");
  try {
    localStorage.setItem("retinascan-theme", theme);
  } catch (e) {}
}

function toggleTheme() {
  setTheme(getTheme() === "dark" ? "light" : "dark");
}

// ── Patients ──────────────────────────────────
async function loadPatients() {
  try {
    const res = await fetch(`${API}/patients/`);
    if (!res.ok) {
      const detail = await readErrorDetail(res);
      throw new Error(`Backend ${res.status}: ${detail}`);
    }
    allPatients = await res.json();
    renderSidebar(allPatients);
  } catch (e) {
    console.error("loadPatients failed:", e);
    showToast({
      type: "error",
      title: "Couldn't load patients",
      message: e.message || "Cannot reach backend",
    });
  }
}

function renderSidebar(patients) {
  const list = document.getElementById("patientList");
  if (!patients.length) {
    list.innerHTML = `<div class="sidebar-empty">No patients found.<br>Add your first patient.</div>`;
    return;
  }
  list.innerHTML = patients
    .map((p) => {
      const initials = p.name
        .split(" ")
        .filter(Boolean)
        .map((w) => w[0])
        .join("")
        .slice(0, 2)
        .toUpperCase();
      const active =
        currentPatient && currentPatient.id === p.id ? " active" : "";
      return `
        <div class="pt-item${active}" data-id="${p.id}" role="button" tabindex="0">
          <div class="pt-avatar">${esc(initials)}</div>
          <div class="pt-info">
            <div class="pt-name">${esc(p.name)}</div>
            <div class="pt-phone">${esc(p.phone)}</div>
          </div>
        </div>`;
    })
    .join("");
}

function filterPatients() {
  const q = document.getElementById("searchInput").value.trim().toLowerCase();
  if (!q) {
    renderSidebar(allPatients);
    return;
  }
  const filtered = allPatients.filter(
    (p) =>
      (p.name || "").toLowerCase().includes(q) || (p.phone || "").includes(q),
  );
  renderSidebar(filtered);
}

async function selectPatient(id) {
  // Guard against switching during pending edits
  if (editMode && currentPatient && currentPatient.id !== id) {
    pendingPatientSwitch = () => selectPatient(id);
    openConfirm({
      title: "Discard unsaved changes?",
      message:
        "You have unsaved edits to this patient. Switching will lose them.",
      okLabel: "Discard & switch",
      onOk: () => {
        cancelEdit();
        if (pendingPatientSwitch) {
          const fn = pendingPatientSwitch;
          pendingPatientSwitch = null;
          fn();
        }
      },
    });
    return;
  }

  try {
    const res = await fetch(`${API}/patients/${id}/record/`);
    if (!res.ok) {
      const detail = await readErrorDetail(res);
      throw new Error(`HTTP ${res.status}${detail ? ` — ${detail}` : ""}`);
    }
    const data = await res.json();
    currentRecord = normalizeRecord(data);
    currentPatient = currentRecord.patient;
    scanContext = null;
    chatHistory = [];
    stagedFiles = [];
    editMode = false;
    const st = currentRecord.stats;
    document.getElementById("stTotal").textContent = st.total_scans ?? 0;
    document.getElementById("stNormal").textContent = st.normal_scans ?? 0;
    document.getElementById("stAbnormal").textContent = st.abnormal_scans ?? 0;
    document.getElementById("phLastScan").textContent =
      `Last Scan: ${fmtDate(st.last_scan)}`;

    renderPatientView();
    renderSidebar(allPatients);
  } catch (e) {
    console.error(`selectPatient(${id}) failed:`, e);
    showToast({
      type: "error",
      title: "Failed to load patient",
      message: e.message,
    });
  }
}

function normalizeRecord(data) {
  if (!data) return { patient: {}, stats: defaultStats(), scans: [] };
  if (data.patient && typeof data.patient === "object") {
    return {
      patient: data.patient,
      stats: data.stats || defaultStats(),
      scans: Array.isArray(data.scans) ? data.scans : [],
    };
  }
  return {
    patient: data,
    stats: data.stats || defaultStats(),
    scans: Array.isArray(data.scans) ? data.scans : [],
  };
}

function defaultStats() {
  return {
    total_scans: 0,
    normal_scans: 0,
    abnormal_scans: 0,
    last_scan_date: null,
  };
}

function renderPatientView() {
  const p = currentPatient || {};
  const st = (currentRecord && currentRecord.stats) || defaultStats();
  const scans = (currentRecord && currentRecord.scans) || [];
  const displayName = p.name || "(unnamed)";
  const safeName = (p.name || "").toString();

  document.getElementById("noSelection").style.display = "none";
  document.getElementById("patientView").style.display = "flex";

  document.getElementById("topbarTitle").textContent = displayName;
  document.getElementById("topbarId").textContent =
    p.id != null ? `#${p.id}` : "";

  const initials =
    safeName
      .split(" ")
      .filter(Boolean)
      .map((w) => w[0])
      .join("")
      .slice(0, 2)
      .toUpperCase() || "?";
  document.getElementById("phAvatar").textContent = initials;
  document.getElementById("phName").textContent = displayName;
  document.getElementById("phAge").textContent = p.age ? `${p.age} yrs` : "—";
  document.getElementById("phGender").textContent = p.gender || "—";
  document.getElementById("phPhone").textContent = p.phone || "—";
  document.getElementById("phJoined").textContent =
    `Joined ${fmtDate(p.created_at)}`;

  document.getElementById("editPhone").value = p.phone || "";
  document.getElementById("editDiagnosis").value = p.diagnosis || "";
  document.getElementById("editNotes").value = p.clinical_notes || "";
  setEditMode(false);

  renderScanHistory(scans);

  document.getElementById("chatMessages").innerHTML = `
    <div class="cm-wrap ai">
      <div class="cm-av">AI</div>
      <div class="cm-bubble">Patient loaded: <strong>${esc(displayName)}</strong>. Upload a retinal scan or ask me about their case.</div>
    </div>`;
  document.getElementById("latestScanDisplay").innerHTML =
    `<div class="latest-empty">No scan analyzed yet for this session.</div>`;
  renderStagedThumbs();
  enableChatSend();

  switchTab("overview");
}

function renderScanHistory(scans) {
  const tbody = document.getElementById("scanHistoryBody");
  if (!scans || !scans.length) {
    tbody.innerHTML = `<tr><td colspan="6" class="empty-row">No scans yet</td></tr>`;
    return;
  }
  tbody.innerHTML = scans
    .map((s, i) => {
      const isNormal = s.prediction && s.prediction.toUpperCase() === "NORMAL";
      const chipCls = isNormal ? "normal" : "abnormal";
      const fillCls = isNormal ? "" : "red";

      return `
        <tr onclick="openPatientScanModal(${s?.id})">
          <td style="color:var(--muted-fg);font-variant-numeric:tabular-nums">${i + 1}</td>
          <td style="font-variant-numeric:tabular-nums;font-size:12px">${fmtDate(s.created_at)}</td>
          <td style="color:var(--gray-700);font-size:12px">${esc(s.filename || "—")}</td>
          <td><span class="pred-chip ${chipCls}">${esc(s.prediction || "—")}</span></td>
          <td>
            <div class="conf-bar-cell">
              <div class="conf-bar-track">
                <div class="conf-bar-fill ${fillCls}" style="width:${s.confidence || 0}%"></div>
              </div>
              <span class="conf-pct">${s.confidence || 0}%</span>
            </div>
          </td>
          <td style="font-size:12px;color:var(--muted-fg)">${esc(s.model_used || "—")}</td>
        </tr>`;
    })
    .join("");
}

// ── Tabs ──────────────────────────────────────
function switchTab(name) {
  document
    .getElementById("tabOverviewBtn")
    .classList.toggle("active", name === "overview");
  document
    .getElementById("tabScanBtn")
    .classList.toggle("active", name === "scan");
  document
    .getElementById("tabOverview")
    .classList.toggle("active", name === "overview");
  document
    .getElementById("tabScan")
    .classList.toggle("active", name === "scan");
}

// ── Edit Mode ─────────────────────────────────
function toggleEditMode() {
  setEditMode(!editMode);
}

function setEditMode(on) {
  editMode = on;
  ["editPhone", "editDiagnosis", "editNotes"].forEach((id) => {
    const el = document.getElementById(id);
    el.disabled = !on;
  });
  document.getElementById("saveBtn").disabled = !on;
  document.getElementById("editToggleBtn").style.display = on
    ? "none"
    : "inline-flex";
  const editActions = document.getElementById("editActions");
  if (editActions) {
    if (on) editActions.removeAttribute("hidden");
    else editActions.setAttribute("hidden", "");
  }

  if (on) {
    // Focus first field after enabling
    setTimeout(() => document.getElementById("editPhone").focus(), 50);
  }
}

function cancelEdit() {
  if (!currentPatient) return;
  // Restore original values
  const p = currentPatient;
  document.getElementById("editPhone").value = p.phone || "";
  document.getElementById("editDiagnosis").value = p.diagnosis || "";
  document.getElementById("editNotes").value = p.clinical_notes || "";
  setEditMode(false);
  showToast({
    type: "info",
    title: "Edit cancelled",
    message: "Changes were not saved.",
    duration: 2500,
  });
}

function setButtonLoading(btn, loading, loadingLabel) {
  if (!btn) return;
  btn.classList.toggle("loading", loading);
  btn.disabled = loading || btn.dataset.alwaysDisabled === "true";
  if (loadingLabel) {
    const lbl = btn.querySelector(".btn-label");
    if (lbl) lbl.textContent = loadingLabel;
  }
}

async function savePatientEdits(e) {
  if (e && typeof e.preventDefault === "function") e.preventDefault();
  if (!currentPatient) return;
  const phone = document.getElementById("editPhone").value.trim();
  const diag = document.getElementById("editDiagnosis").value.trim();
  const notes = document.getElementById("editNotes").value.trim();
  const saveBtn = document.getElementById("saveBtn");

  setButtonLoading(saveBtn, true, "Saving…");

  try {
    const res = await fetch(`${API}/patients/${currentPatient.id}/`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ phone, diagnosis: diag, clinical_notes: notes }),
    });
    if (!res.ok) {
      const detail = await readErrorDetail(res);
      throw new Error(detail || "Update failed");
    }
    const updated = await res.json();
    const updatedPatient =
      updated && updated.patient ? updated.patient : updated;
    currentPatient = updatedPatient;
    const idx = allPatients.findIndex((p) => p.id === updatedPatient.id);
    if (idx !== -1) allPatients[idx] = updatedPatient;

    setEditMode(false);
    renderSidebar(allPatients);
    showToast({
      type: "success",
      title: "Patient updated",
      message: "Your changes have been saved.",
    });

    document.getElementById("phPhone").textContent = updatedPatient.phone || "";
  } catch (e) {
    showToast({
      type: "error",
      title: "Couldn't save changes",
      message: e.message,
    });
  } finally {
    // Restore label
    const lbl = saveBtn.querySelector(".btn-label");
    if (lbl) lbl.textContent = "Save Changes";
    setButtonLoading(saveBtn, false);
  }
}

// ── Create Patient ────────────────────────────
function openNewPatientModal() {
  document.getElementById("newPatientModal").classList.add("open");
  setTimeout(() => document.getElementById("npName").focus(), 100);
}

function openPatientScanModal(r) {
  document.getElementById("patientScanModal").classList.add("open");
  document.querySelector("#patientScanModal .modal-body").innerHTML =
    buildSingleResultHtml(...currentRecord?.scans?.filter((a) => a?.id == r));
}

function closePatientScanModal() {
  document.getElementById("patientScanModal").classList.remove("open");
}

function closeNewPatientModal() {
  document.getElementById("newPatientModal").classList.remove("open");
  ["npName", "npPhone", "npAge", "npDiagnosis", "npNotes"].forEach((id) => {
    const el = document.getElementById(id);
    if (el) el.value = "";
  });
  const gender = document.getElementById("npGender");
  if (gender) gender.value = "";
}

async function createPatient() {
  const name = document.getElementById("npName").value.trim();
  const phone = document.getElementById("npPhone").value.trim();
  const age = parseInt(document.getElementById("npAge").value) || null;
  const gender = document.getElementById("npGender").value;
  const diag = document.getElementById("npDiagnosis").value.trim();
  const notes = document.getElementById("npNotes").value.trim();
  const btn = document.getElementById("npCreateBtn");

  if (!name || !phone) {
    showToast({
      type: "error",
      title: "Missing required fields",
      message: "Name and phone are required.",
    });
    return;
  }

  setButtonLoading(btn, true, "Registering…");

  try {
    const res = await fetch(`${API}/patients/`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        name,
        phone,
        age,
        gender,
        diagnosis: diag,
        clinical_notes: notes,
      }),
    });
    if (!res.ok) {
      const detail = await readErrorDetail(res);
      throw new Error(detail || "Registration failed");
    }
    const created = await res.json();
    const newPt = created && created.patient ? created.patient : created;
    if (!newPt || newPt.id == null) {
      throw new Error("Backend response missing patient id");
    }
    allPatients.push(newPt);
    allPatients.sort((a, b) => (a.name || "").localeCompare(b.name || ""));
    renderSidebar(allPatients);
    closeNewPatientModal();
    showToast({
      type: "success",
      title: "Patient registered",
      message: `${newPt.name} has been added.`,
    });
    selectPatient(newPt.id);
  } catch (e) {
    showToast({
      type: "error",
      title: "Registration failed",
      message: e.message,
    });
  } finally {
    const lbl = btn.querySelector(".btn-label");
    if (lbl) lbl.textContent = "Register";
    setButtonLoading(btn, false);
  }
}

// ── Chat & Scan ───────────────────────────────
function stageFiles(e) {
  const files = Array.from(e.target.files || []);
  if (!files.length) return;
  // Validate type and size (max 10MB each)
  const MAX = 10 * 1024 * 1024;
  let rejected = 0;
  files.forEach((f) => {
    if (!f.type.startsWith("image/")) {
      rejected++;
      return;
    }
    if (f.size > MAX) {
      rejected++;
      return;
    }
    stagedFiles.push(f);
  });
  if (rejected > 0) {
    showToast({
      type: "error",
      title: "Some files were skipped",
      message: `${rejected} file(s) weren't images or exceeded 10MB.`,
    });
  }
  renderStagedThumbs();
  enableChatSend();
  // Reset so picking the same file again still triggers change
  e.target.value = "";
}

function renderStagedThumbs() {
  const wrap = document.getElementById("stagedThumbs");
  wrap.innerHTML = "";
  if (!stagedFiles.length) {
    wrap.hidden = true;
    return;
  }
  wrap.hidden = false;
  stagedFiles.forEach((f, i) => {
    const url = URL.createObjectURL(f);
    const d = document.createElement("div");
    d.className = "staged-thumb-item";
    d.innerHTML = `<img src="${url}" alt="${esc(f.name)}" /><button type="button" class="staged-remove-btn" data-idx="${i}" aria-label="Remove image">×</button>`;
    wrap.appendChild(d);
  });
}

function removeStaged(i) {
  stagedFiles.splice(i, 1);
  renderStagedThumbs();
  enableChatSend();
}

function enableChatSend() {
  const inp = document.getElementById("chatInput");
  const btn = document.getElementById("chatSendBtn");
  if (!inp || !btn) return;
  btn.disabled =
    (inp.value.trim() === "" && stagedFiles.length === 0) || chatBusy;
}

function handleChatKey(e) {
  if (e.key === "Enter" && !e.shiftKey) {
    e.preventDefault();
    sendChat();
  }
}

function autoResizeTextarea(el) {
  el.style.height = "auto";
  el.style.height = Math.min(el.scrollHeight, 100) + "px";
}

async function sendChat() {
  if (!currentPatient) {
    showToast({
      type: "info",
      title: "No patient selected",
      message: "Select a patient first to send scans or messages.",
    });
    return;
  }
  const inp = document.getElementById("chatInput");
  const text = inp.value.trim();
  if ((text === "" && stagedFiles.length === 0) || chatBusy) return;

  const filesCopy = [...stagedFiles];
  stagedFiles = [];
  renderStagedThumbs();
  inp.value = "";
  inp.style.height = "auto";
  chatBusy = true;
  enableChatSend();

  const chatEl = document.getElementById("chatMessages");

  if (filesCopy.length > 0 || text) {
    const imgPreviews = filesCopy
      .map(
        (f) =>
          `<img src="${URL.createObjectURL(f)}" style="height:64px;border-radius:6px;margin:0 4px 4px 0;border:1px solid var(--border);object-fit:cover" alt="${esc(f.name)}" />`,
      )
      .join("");
    appendChatBubble(
      "user",
      (imgPreviews
        ? `<div style="margin-bottom:8px;display:flex;flex-wrap:wrap">${imgPreviews}</div>`
        : "") + esc(text),
      true,
    );
  }

  if (filesCopy.length > 0) {
    const typingEl = appendTyping(chatEl);
    try {
      const fd = new FormData();
      filesCopy.forEach((f) => fd.append("files", f));
      if (currentPatient) fd.append("patient_id", currentPatient.id);

      const res = await fetch(`${API}/analyze/`, { method: "POST", body: fd });
      const data = await res.json();
      if (!res.ok)
        throw new Error(
          data.detail || data.message || `Analysis failed (HTTP ${res.status})`,
        );
      if (!data.results || data.results.length === 0)
        throw new Error("No results returned");

      typingEl.remove();
      const firstResult = data.results[0];
      scanContext = firstResult;

      appendChatBubble("ai", buildResultCardHtml(data.results), true);

      document.getElementById("latestScanDisplay").innerHTML =
        buildLatestScanHtml(firstResult);

      try {
        const recRes = await fetch(
          `${API}/patients/${currentPatient.id}/record/`,
        );
        if (recRes.ok) {
          const rec = await recRes.json();
          currentRecord = normalizeRecord(rec);
          const st = currentRecord.stats;
          document.getElementById("stTotal").textContent = st.total_scans ?? 0;
          document.getElementById("stNormal").textContent =
            st.normal_scans ?? 0;
          document.getElementById("stAbnormal").textContent =
            st.abnormal_scans ?? 0;
          renderScanHistory(currentRecord.scans);
        }
      } catch (_) {
        // Non-fatal: stats just won't refresh
      }
    } catch (e) {
      typingEl.remove();
      appendChatBubble("ai", `Error: ${esc(e.message)}`, false, true);
      chatBusy = false;
      enableChatSend();
      return;
    }
  }

  if (text) {
    const typingEl = appendTyping(chatEl);
    try {
      const res = await fetch(`${API}/chat/`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          message: text,
          scan_context: scanContext,
          history: chatHistory.map((m) => ({
            role: m.role === "ai" ? "model" : "user",
            content: m.text,
          })),
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok)
        throw new Error(
          data.detail || data.message || `Chat failed (HTTP ${res.status})`,
        );

      typingEl.remove();
      appendChatBubble("ai", esc(data.reply), false);
      chatHistory.push({ role: "user", text });
      chatHistory.push({ role: "ai", text: data.reply });
    } catch (e) {
      typingEl.remove();
      appendChatBubble("ai", `AI error: ${esc(e.message)}`, false, true);
    }
  }

  chatBusy = false;
  enableChatSend();
}

function appendChatBubble(role, html, isHtml = false, isError = false) {
  const chatEl = document.getElementById("chatMessages");
  const wrap = document.createElement("div");
  wrap.className = `cm-wrap ${role}`;
  const avTxt = role === "ai" ? "AI" : "U";
  const errCls = isError ? " error" : "";
  const content = isHtml
    ? html
    : `<div style="white-space:pre-wrap">${html}</div>`;
  wrap.innerHTML = `
    <div class="cm-av">${avTxt}</div>
    <div class="cm-bubble${errCls}">${content}</div>`;
  chatEl.appendChild(wrap);
  chatEl.scrollTop = chatEl.scrollHeight;
}

function appendTyping(container) {
  const wrap = document.createElement("div");
  wrap.className = "cm-wrap ai";
  wrap.innerHTML = `<div class="cm-av">AI</div><div class="cm-bubble"><div class="typing-dots"><span></span><span></span><span></span></div></div>`;
  container.appendChild(wrap);
  container.scrollTop = container.scrollHeight;
  return wrap;
}

function buildResultCardHtml(results) {
  const tabs =
    results.length > 1
      ? `<div class="src-tabs">
          ${results
            .map(
              (r, i) =>
                `<button type="button" class="src-tab${i === 0 ? " active" : ""}" data-idx="${i}">${esc(
                  r.filename || `Image ${i + 1}`,
                )}</button>`,
            )
            .join("")}
        </div>`
      : "";
  const panels = results
    .map(
      (r, i) =>
        `<div class="rpanel" style="${i > 0 ? "display:none" : ""}">
        ${buildSingleResultHtml(r)}
      </div>`,
    )
    .join("");
  return tabs + panels;
}

function showResultTab(btn, idx) {
  const bubble = btn.closest(".cm-bubble");
  if (!bubble) return;
  bubble.querySelectorAll(".src-tab").forEach((t, i) => {
    t.classList.toggle("active", i === idx);
  });
  bubble.querySelectorAll(".rpanel").forEach((p, i) => {
    p.style.display = i === idx ? "" : "none";
  });
}

function buildSingleResultHtml(r) {
  const isNormal = r.prediction && r.prediction.toUpperCase() === "NORMAL";
  const col = isNormal ? "var(--green-600)" : "var(--red-600)";
  let bars = "";
  if (r.all_classes) {
    Object.entries(r.all_classes)
      .sort((a, b) => b[1] - a[1])
      .forEach(([cls, pct]) => {
        const isTop = cls === r.prediction;
        const fc = isTop && !isNormal ? "red" : "";
        bars += `
          <div class="src-row">
            <span class="src-lbl">${esc(cls)}</span>
            <div class="src-track"><div class="src-fill ${fc}" style="width:${pct}%"></div></div>
            <span class="src-pct">${pct}%</span>
          </div>`;
      });
  }
  const heatmap = r.gradcam_base64
    ? `<img class="src-heatmap" src="data:image/png;base64,${r.gradcam_base64}" alt="Grad-CAM heatmap" />`
    : "";
  return `
    <div class="scan-result-card">
      <div class="src-prediction">
        Detected: <span style="color:${col}">${esc(r.prediction)}</span>
        <span class="src-conf"> · ${r.confidence}% · ${esc(r.model_used)}</span>
      </div>
      <div class="src-bars">${bars}</div>
      ${heatmap}
      <div class="src-disclaimer">⚕ For clinical guidance only. Consult an ophthalmologist.</div>
    </div>`;
}

function buildLatestScanHtml(r) {
  return `<div style="padding:4px 0">${buildSingleResultHtml(r)}</div>`;
}

// ── Confirm Dialog ────────────────────────────
let confirmResolver = null;

function openConfirm({ title, message, okLabel = "Confirm", onOk }) {
  document.getElementById("confirmTitle").textContent = title;
  document.getElementById("confirmMessage").textContent = message;
  const okBtn = document.getElementById("confirmOkBtn");
  const lbl = okBtn.querySelector(".btn-label");
  if (lbl) lbl.textContent = okLabel;
  document.getElementById("confirmModal").classList.add("open");
  confirmResolver = onOk;
}

function closeConfirm(ok) {
  document.getElementById("confirmModal").classList.remove("open");
  if (ok && typeof confirmResolver === "function") confirmResolver();
  confirmResolver = null;
  setButtonLoading(document.getElementById("confirmOkBtn"), false);
}

// ── Toast (stacked, dismissible) ──────────────
const TOAST_ICONS = {
  success: '<polyline points="20 6 9 17 4 12" />',
  error:
    '<line x1="18" y1="6" x2="6" y2="18" /><line x1="6" y1="6" x2="18" y2="18" />',
  info: '<line x1="12" y1="16" x2="12" y2="12" /><circle cx="12" cy="8" r="0.5" fill="currentColor" /><circle cx="12" cy="8" r="1" fill="currentColor" />',
};

function showToast({
  type = "info",
  title = "",
  message = "",
  duration = 4000,
}) {
  const region = document.getElementById("toastRegion");
  const toast = document.createElement("div");
  toast.className = `toast ${type}`;
  toast.setAttribute("role", type === "error" ? "alert" : "status");

  const iconSvg = TOAST_ICONS[type] || TOAST_ICONS.info;
  toast.innerHTML = `
    <div class="toast-icon"><svg viewBox="0 0 24 24">${iconSvg}</svg></div>
    <div class="toast-body">
      ${title ? `<div class="toast-title">${esc(title)}</div>` : ""}
      ${message ? `<div class="toast-message">${esc(message)}</div>` : ""}
    </div>
    <button type="button" class="toast-close" aria-label="Dismiss">
      <svg viewBox="0 0 24 24"><line x1="18" y1="6" x2="6" y2="18" /><line x1="6" y1="6" x2="18" y2="18" /></svg>
    </button>
    <div class="toast-progress" style="animation-duration:${duration}ms"></div>
  `;

  region.appendChild(toast);

  const dismiss = () => {
    toast.classList.add("toast-leaving");
    setTimeout(() => toast.remove(), 200);
  };

  toast.querySelector(".toast-close").addEventListener("click", dismiss);
  const timer = setTimeout(dismiss, duration);

  // Pause on hover
  toast.addEventListener("mouseenter", () => {
    clearTimeout(timer);
    const progress = toast.querySelector(".toast-progress");
    if (progress) progress.style.animationPlayState = "paused";
  });
  toast.addEventListener("mouseleave", () => {
    const progress = toast.querySelector(".toast-progress");
    if (progress) {
      progress.style.animationPlayState = "running";
      // Resume by re-triggering after remaining time
    }
    setTimeout(dismiss, 1200);
  });
}

// ── Utilities ─────────────────────────────────
async function readErrorDetail(res) {
  try {
    const ct = res.headers.get("content-type") || "";
    if (ct.includes("application/json")) {
      const body = await res.json();
      return body.detail || body.message || JSON.stringify(body);
    }
    const text = await res.text();
    return text.slice(0, 200) || null;
  } catch (e) {
    return null;
  }
}

function esc(s) {
  return String(s == null ? "" : s)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function fmtDate(s) {
  if (!s) return "—";
  try {
    return new Date(s).toLocaleDateString("en-GB", {
      day: "2-digit",
      month: "short",
      year: "numeric",
    });
  } catch (e) {
    return "—";
  }
}