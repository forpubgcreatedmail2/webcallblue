/* ============================================================
   Dial — Main.js | Login + WebRTC + Friends + Call UI
   Final stable build — two-way calls, ICE buffering, reconnect, logout
   ============================================================ */

let isCalling = false;
const pendingIce = {}; // store ICE candidates before remote desc

let ws = null;
let pc = null;
let userId = null;
let localStream = null;
let remoteStream = null;
let peerId = null;
let myFriends = [];
let myRequests = [];
let latestServerUsers = {};
let reconnectEnabled = true;
let reconnectAttempts = 0;
const RECONNECT_MAX = 4;
let wsConnectedOnce = false;

let callStartTs = null;
let callTimerInterval = null;
let currentFacingMode = "user";

/* ===== UI Elements ===== */
const currentUserEl = document.getElementById("currentUser");
const currentPeerEl = document.getElementById("currentPeer");
const msgInput = document.getElementById("msgInput");
const messagesDiv = document.getElementById("messages");
const callBtn = document.getElementById("callBtn");
const hangupBtn = document.getElementById("hangupBtn");
const muteBtn = document.getElementById("muteBtn");
const videoBtn = document.getElementById("videoBtn");
const remoteVideo = document.getElementById("remoteVideo");
const localVideo = document.getElementById("localVideo");
const onlineCount = document.getElementById("onlineCount");
const wsStatusEl = document.getElementById("wsStatus");
const ringOverlay = document.getElementById("ringOverlay");
const ringFrom = document.getElementById("ringFrom");
const acceptBtn = document.getElementById("acceptBtn");
const rejectBtn = document.getElementById("rejectBtn");
const connectBtn = document.getElementById("connectBtn");
const reconnectBtn = document.getElementById("reconnectBtn");
const logoutBtn = document.getElementById("logoutBtn");

/* ===== Toast helper ===== */
function showToast(text) {
  const toast = document.getElementById("toast");
  toast.textContent = text;
  toast.classList.remove("hidden");
  setTimeout(() => toast.classList.add("hidden"), 2500);
}

/* ===== WS helpers ===== */
function setWsStatus(text, color) {
  wsStatusEl.textContent = text;
  document.getElementById("wsDot").style.background = color || "var(--muted)";
}

/* ===== WebSocket connect ===== */
function connectWS(force = false) {
  const token = localStorage.getItem("dial_token");
  if (!token || !userId) {
    showToast("Please log in first");
    return;
  }

  if (ws && (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING)) return;

  if (!force && reconnectAttempts >= RECONNECT_MAX) {
    setWsStatus("Reconnect disabled", "#fb7185");
    return;
  }

  reconnectAttempts++;
  ws = new WebSocket((location.protocol === "https:" ? "wss://" : "ws://") + location.host);
  setWsStatus("Connecting…", "#f59e0b");

  ws.onopen = () => {
    reconnectAttempts = 0;
    ws.send(JSON.stringify({ type: "register", from: userId, token }));
    setWsStatus("Connected", "#10b981");
    console.log("✅ WS registered for", userId);
  };

  ws.onclose = () => {
    setWsStatus("Disconnected", "#9ca3af");
    ws = null;
    cleanupOnDisconnect();
    if (reconnectEnabled && reconnectAttempts < RECONNECT_MAX) setTimeout(connectWS, 2000);
    else setWsStatus("Reconnect failed", "#fb7185");
  };

  ws.onerror = (e) => {
    console.warn("WS error", e);
    setWsStatus("Error", "#fb7185");
  };

  ws.onmessage = (ev) => {
    try {
      const msg = JSON.parse(ev.data);
      handleWSMessage(msg);
    } catch (e) {
      console.warn("Invalid WS message", ev.data);
    }
  };
}

/* ===== Handle WS messages ===== */
function handleWSMessage(msg) {
  const { type } = msg;

  if (type === "online_list") {
    latestServerUsers = msg.users;
    renderUserList(msg.users);
    return;
  }

  if (type === "my_profile") {
    myFriends = msg.profile.friends || [];
    myRequests = msg.profile.requests || [];
    renderUserList(latestServerUsers);
    return;
  }

  if (type === "friend_request") {
    if (!myRequests.includes(msg.from)) myRequests.push(msg.from);
    showToast("Friend request from " + msg.from);
    renderUserList(latestServerUsers);
    return;
  }

  if (type === "friend_request_sent") {
    showToast("Friend request sent to " + msg.to);
    renderUserList(latestServerUsers);
    return;
  }

  if (type === "friend_accept") {
    showToast("Friend request accepted with " + (msg.with || msg.from));
    if (!myFriends.includes(msg.with)) myFriends.push(msg.with);
    renderUserList(latestServerUsers);
    return;
  }

  if (type === "error") {
    if (msg.message && msg.message.toLowerCase().includes("auth")) {
      showToast("Auth failed — login again");
      logoutLocal();
      return;
    }
    showToast("Server error: " + (msg.message || "unknown"));
    return;
  }

  // ---- WebRTC Signaling ----
  if (type === "offer") return onIncomingOffer(msg.from, msg.data);
  if (type === "answer") return onAnswer(msg.from, msg.data);
  if (type === "ice-candidate") return onCandidate(msg.from, msg.data);
  if (type === "hangup") return stopCall();

  // ---- Chat ----
  if (type === "message") appendMsg(msg.from + ": " + msg.data.text, false, new Date());
}

/* ===== User list ===== */
function renderUserList(users) {
  const list = document.querySelector(".user-list");
  list.innerHTML = "";
  let count = 0;
  for (const id in users) {
    if (id === userId) continue;
    const u = users[id];
    const div = document.createElement("div");
    div.className = "user-item";
    div.innerHTML = `
      <div style="display:flex;gap:10px;align-items:center">
        <div class="dot ${u.online ? "on" : "off"}"></div>
        <span>${id}</span>
      </div>
      <div class="actions"></div>`;
    const actions = div.querySelector(".actions");
    if (myFriends.includes(id)) {
      const btn = document.createElement("button");
      btn.className = "btn-small";
      btn.textContent = "📞";
      btn.onclick = () => startCallIfFriend(id);
      actions.appendChild(btn);
    } else if (myRequests.includes(id)) {
      const b = document.createElement("button");
      b.className = "btn-small";
      b.textContent = "Accept";
      b.onclick = () => sendSig("friend_accept", id);
      actions.appendChild(b);
    } else if (u.requests?.includes(userId)) {
      const b = document.createElement("button");
      b.className = "btn-small muted-btn";
      b.textContent = "Pending";
      actions.appendChild(b);
    } else {
      const b = document.createElement("button");
      b.className = "btn-small";
      b.textContent = "Add";
      b.onclick = () => sendSig("friend_request", id);
      actions.appendChild(b);
    }
    if (u.online) count++;
    list.appendChild(div);
  }
  onlineCount.textContent = `${count} online`;
}

/* ===== Chat ===== */
document.getElementById("sendBtn").onclick = sendMessage;
msgInput.addEventListener("keydown", (e) => {
  if (e.key === "Enter" && !e.shiftKey) {
    e.preventDefault();
    sendMessage();
  }
});

function sendMessage() {
  if (!ws || ws.readyState !== WebSocket.OPEN) return alert("Connect WS first");
  const text = msgInput.value.trim();
  if (!text) return;
  const to = peerId;
  ws.send(JSON.stringify({ type: "message", from: userId, to, data: { text } }));
  appendMsg("Me: " + text, true, new Date());
  msgInput.value = "";
}

function appendMsg(text, me, date) {
  const div = document.createElement("div");
  div.className = me ? "msg me" : "msg";
  const time = date ? ` ${("0" + date.getHours()).slice(-2)}:${("0" + date.getMinutes()).slice(-2)}` : "";
  div.textContent = text + time;
  messagesDiv.appendChild(div);
  messagesDiv.scrollTop = messagesDiv.scrollHeight;
}

/* ===== WebRTC Core ===== */
function createPeerConnection() {
  if (pc) return;
  pc = new RTCPeerConnection({
    iceServers: [
      { urls: ["stun:stun.l.google.com:19302"] },
      {
        urls: "turn:openrelay.metered.ca:80",
        username: "openrelayproject",
        credential: "openrelayproject"
      }
    ]
  });

  pc.onicecandidate = (e) => {
    if (e.candidate && peerId) sendSig("ice-candidate", peerId, e.candidate);
  };

  pc.ontrack = (e) => {
    if (!remoteStream) remoteStream = new MediaStream();
    e.streams[0].getTracks().forEach((t) => remoteStream.addTrack(t));
    remoteVideo.srcObject = remoteStream;
  };

  pc.onconnectionstatechange = () => {
    if (["disconnected", "failed", "closed"].includes(pc.connectionState)) stopCall();
  };

  if (localStream) localStream.getTracks().forEach((t) => pc.addTrack(t, localStream));
}

/* Local media */
async function prepareLocalMedia() {
  if (localStream) return;
  localStream = await navigator.mediaDevices.getUserMedia({
    video: { facingMode: currentFacingMode },
    audio: true
  });
  localVideo.srcObject = localStream;
}

/* Outgoing call */
async function startCallIfFriend(to) {
  if (!myFriends.includes(to)) return alert("Only friends can be called.");
  if (isCalling) return showToast("Already calling...");
  isCalling = true;
  peerId = to;
  currentPeerEl.textContent = peerId;
  await prepareLocalMedia();
  createPeerConnection();
  const offer = await pc.createOffer();
  await pc.setLocalDescription(offer);
  sendSig("offer", peerId, offer);
  callBtn.disabled = true;
  hangupBtn.disabled = false;
  startCallTimer();
  showToast("Calling " + peerId + "…");
}

/* Incoming offer */
async function onIncomingOffer(from, offer) {
  peerId = from;
  ringFrom.textContent = from;
  ringOverlay.classList.add("active");

  acceptBtn.onclick = async () => {
    ringOverlay.classList.remove("active");
    currentPeerEl.textContent = peerId;
    await prepareLocalMedia();
    createPeerConnection();
    await pc.setRemoteDescription(new RTCSessionDescription(offer));
    await drainPendingIce(from);
    const answer = await pc.createAnswer();
    await pc.setLocalDescription(answer);
    sendSig("answer", from, answer);
    callBtn.disabled = true;
    hangupBtn.disabled = false;
    startCallTimer();
  };

  rejectBtn.onclick = () => {
    ringOverlay.classList.remove("active");
    sendSig("reject", from, null);
    peerId = null;
    showToast("Call rejected");
  };
}

/* Answer from callee */
async function onAnswer(from, answer) {
  if (!pc) {
    createPeerConnection();
    if (localStream) localStream.getTracks().forEach((t) => pc.addTrack(t, localStream));
  }
  await pc.setRemoteDescription(new RTCSessionDescription(answer));
  await drainPendingIce(from);
}

/* ICE buffering */
function onCandidate(from, candidate) {
  if (!from) return;
  if (!pc || !pc.remoteDescription || !pc.remoteDescription.type) {
    pendingIce[from] = pendingIce[from] || [];
    pendingIce[from].push(candidate);
    console.log("Buffered ICE from", from);
    return;
  }
  pc.addIceCandidate(new RTCIceCandidate(candidate)).catch((e) =>
    console.warn("ICE add failed", e)
  );
}

async function drainPendingIce(from) {
  const list = pendingIce[from] || [];
  for (const cand of list) {
    try {
      await pc.addIceCandidate(new RTCIceCandidate(cand));
    } catch (e) {
      console.warn("drain candidate failed", e);
    }
  }
  pendingIce[from] = [];
}

/* Hangup + stop */
hangupBtn.onclick = () => stopCall(true);

function stopCall(emitHangup = false) {
  if (emitHangup && peerId && ws?.readyState === WebSocket.OPEN) sendSig("hangup", peerId, null);
  if (pc) pc.close();
  pc = null;
  isCalling = false;
  callBtn.disabled = false;
  hangupBtn.disabled = true;
  peerId = null;
  currentPeerEl.textContent = "—";
  if (remoteStream) {
    remoteStream.getTracks().forEach((t) => t.stop());
    remoteStream = null;
    remoteVideo.srcObject = null;
  }
  stopCallTimer();
}

/* Call timer */
function startCallTimer() {
  callStartTs = Date.now();
  if (callTimerInterval) clearInterval(callTimerInterval);
  callTimerInterval = setInterval(() => {
    const diff = Date.now() - callStartTs;
    const s = Math.floor(diff / 1000) % 60;
    const m = Math.floor(diff / 60000);
    document.getElementById("callTimer").textContent = `${("0" + m).slice(-2)}:${("0" + s).slice(-2)}`;
  }, 1000);
}
function stopCallTimer() {
  if (callTimerInterval) clearInterval(callTimerInterval);
  callTimerInterval = null;
  document.getElementById("callTimer").textContent = "00:00";
}

/* ===== Utility ===== */
function sendSig(type, to, data) {
  if (ws && ws.readyState === WebSocket.OPEN) {
    ws.send(JSON.stringify({ type, from: userId, to, data }));
  }
}

/* ===== Camera/Mic toggles ===== */
document.getElementById("switchCameraBtn").onclick = async () => {
  if (!localStream) return;
  currentFacingMode = currentFacingMode === "user" ? "environment" : "user";
  const newStream = await navigator.mediaDevices.getUserMedia({
    video: { facingMode: currentFacingMode },
    audio: true
  });
  const newTrack = newStream.getVideoTracks()[0];
  const sender = pc?.getSenders().find((s) => s.track?.kind === "video");
  if (sender) sender.replaceTrack(newTrack);
  localVideo.srcObject = newStream;
  localStream.getTracks().forEach((t) => t.stop());
  localStream = newStream;
};

muteBtn.onclick = () => {
  if (!localStream) return showToast("No local media");
  localStream.getAudioTracks().forEach((t) => (t.enabled = !t.enabled));
  muteBtn.textContent = localStream.getAudioTracks()[0].enabled ? "Mute" : "Unmute";
};

videoBtn.onclick = () => {
  if (!localStream) return showToast("No local media");
  localStream.getVideoTracks().forEach((t) => (t.enabled = !t.enabled));
  videoBtn.textContent = localStream.getVideoTracks()[0].enabled ? "Video Off" : "Video On";
};

/* ===== Auth & Auto Login ===== */
const loginModal = document.getElementById("loginModal");
const signupModal = document.getElementById("signupModal");

document.getElementById("toSignup").onclick = () => {
  loginModal.classList.remove("active");
  signupModal.classList.add("active");
};
document.getElementById("toLogin").onclick = () => {
  signupModal.classList.remove("active");
  loginModal.classList.add("active");
};

document.getElementById("signupBtn").onclick = async () => {
  const name = suName.value.trim(),
    mobile = suMobile.value.trim(),
    password = suPass.value.trim(),
    confirm = suConfirm.value.trim();
  if (!name || !mobile || !password || !confirm) return alert("All fields required");
  const res = await fetch("/signup", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ name, mobile, password, confirm })
  });
  const data = await res.json();
  if (data.error) return alert(data.error);
  alert("Account created, please login");
  signupModal.classList.remove("active");
  loginModal.classList.add("active");
};

document.getElementById("loginBtn").onclick = async () => {
  const mobile = liMobile.value.trim(),
    password = liPass.value.trim();
  if (!mobile || !password) return alert("Fill all fields");
  const res = await fetch("/login", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ mobile, password })
  });
  const data = await res.json();
  if (data.error) return alert(data.error);
  localStorage.setItem("dial_token", data.token);
  localStorage.setItem("dial_userId", data.mobile);
  localStorage.setItem("dial_name", data.name || data.mobile);
  loginModal.classList.remove("active");
  showToast("Welcome " + (data.name || data.mobile));
  userId = data.mobile;
  currentUserEl.textContent = userId;
  connectWS(true);
};

function logoutLocal() {
  localStorage.clear();
  location.reload();
}
logoutBtn.onclick = logoutLocal;

window.addEventListener("load", () => {
  const token = localStorage.getItem("dial_token");
  const uid = localStorage.getItem("dial_userId");
  const name = localStorage.getItem("dial_name");

  if (token && uid) {
    userId = uid;
    currentUserEl.textContent = name || uid;
    loginModal.classList.remove("active");
    signupModal.classList.remove("active");
    showToast("Restored session for " + (name || uid));

    // 🕐 Small delay ensures WS + DOM both ready
    setTimeout(() => {
      if (!wsConnectedOnce) {
        wsConnectedOnce = true;
        connectWS(true);
      }
    }, 300);
  } else {
    loginModal.classList.add("active");
  }
});


