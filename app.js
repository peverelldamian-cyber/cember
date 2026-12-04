import { initializeApp } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-app.js";
import {
  getAuth, onAuthStateChanged, signInWithEmailAndPassword,
  createUserWithEmailAndPassword, updateProfile, signOut
} from "https://www.gstatic.com/firebasejs/10.12.2/firebase-auth.js";
import {
  getFirestore, doc, getDoc, setDoc, collection, addDoc, deleteDoc,
  query, orderBy, limitToLast, onSnapshot, serverTimestamp
} from "https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore.js";

// ---- Firebase ayarları (gizli değil; koruma güvenlik kurallarında) ----
const firebaseConfig = {
  apiKey: "AIzaSyD6a8FoiDCjCS5_X-_4UpyY3PthDzUNoB0",
  authDomain: "cember-c83aa.firebaseapp.com",
  projectId: "cember-c83aa",
  storageBucket: "cember-c83aa.firebasestorage.app",
  messagingSenderId: "1036165645223",
  appId: "1:1036165645223:web:683bf18998362513bcac82"
};

const app = initializeApp(firebaseConfig);
const auth = getAuth(app);
const db = getFirestore(app);
const ROOM = "genel";

// ---- Yardımcılar ----
const $ = (id) => document.getElementById(id);
const SCREENS = ["loading", "auth", "pending", "chat"];
function show(id) {
  for (const s of SCREENS) $(s).classList.toggle("hidden", s !== id);
}
function toast(text) {
  const t = $("toast");
  t.textContent = text;
  t.classList.remove("hidden");
  clearTimeout(toast._t);
  toast._t = setTimeout(() => t.classList.add("hidden"), 2500);
}
function colorFor(uid) {
  let h = 0;
  for (const c of uid) h = (h * 31 + c.charCodeAt(0)) % 360;
  return `hsl(${h} 70% 68%)`;
}
const timeFmt = new Intl.DateTimeFormat("tr-TR", { hour: "2-digit", minute: "2-digit" });
const dayFmt = new Intl.DateTimeFormat("tr-TR", { day: "numeric", month: "long", weekday: "long" });
function dayLabel(d) {
  const today = new Date();
  const y = new Date(); y.setDate(today.getDate() - 1);
  if (d.toDateString() === today.toDateString()) return "Bugün";
  if (d.toDateString() === y.toDateString()) return "Dün";
  return dayFmt.format(d);
}

// ---- Service worker (ana ekran + bildirim) ----
let swReg = null;
if ("serviceWorker" in navigator) {
  navigator.serviceWorker.register("./sw.js").then((r) => (swReg = r)).catch(() => {});
}

// ---- Giriş / kayıt ----
let mode = "login";
function setMode(m) {
  mode = m;
  $("tabLogin").classList.toggle("active", m === "login");
  $("tabRegister").classList.toggle("active", m === "register");
  $("nameInput").classList.toggle("hidden", m === "login");
  $("nameInput").required = m === "register";
  $("passInput").autocomplete = m === "login" ? "current-password" : "new-password";
  $("authBtn").textContent = m === "login" ? "Giriş yap" : "Hesap oluştur";
  $("authError").textContent = "";
}
$("tabLogin").onclick = () => setMode("login");
$("tabRegister").onclick = () => setMode("register");

const AUTH_ERRORS = {
  "auth/invalid-credential": "E-posta veya şifre hatalı.",
  "auth/wrong-password": "E-posta veya şifre hatalı.",
  "auth/user-not-found": "Bu e-postayla bir hesap yok.",
  "auth/email-already-in-use": "Bu e-postayla zaten bir hesap var, giriş yap.",
  "auth/weak-password": "Şifre en az 6 karakter olmalı.",
  "auth/invalid-email": "E-posta adresi geçersiz.",
  "auth/too-many-requests": "Çok fazla deneme yapıldı, biraz sonra tekrar dene.",
  "auth/network-request-failed": "İnternet bağlantısı yok gibi görünüyor."
};

$("authForm").onsubmit = async (e) => {
  e.preventDefault();
  const email = $("emailInput").value.trim();
  const pass = $("passInput").value;
  const name = $("nameInput").value.trim();
  $("authBtn").disabled = true;
  $("authError").textContent = "";
  try {
    if (mode === "register") {
      const cred = await createUserWithEmailAndPassword(auth, email, pass);
      await updateProfile(cred.user, { displayName: name || email.split("@")[0] });
      await route(cred.user);
    } else {
      await signInWithEmailAndPassword(auth, email, pass);
    }
  } catch (err) {
    $("authError").textContent = AUTH_ERRORS[err.code] || "Bir şeyler ters gitti: " + err.code;
  } finally {
    $("authBtn").disabled = false;
  }
};

// ---- Üyelik kontrolü ----
async function isMember(uid) {
  try {
    const snap = await getDoc(doc(db, "members", uid));
    return snap.exists();
  } catch {
    return false; // listede değilse kurallar okumayı reddeder
  }
}

$("copyUid").onclick = async () => {
  try {
    await navigator.clipboard.writeText($("uidBox").textContent);
    toast("Kod kopyalandı");
  } catch {
    toast("Kopyalanamadı, kodu elle seç");
  }
};
$("recheck").onclick = () => auth.currentUser && route(auth.currentUser);
$("logout1").onclick = () => signOut(auth);
$("logout2").onclick = () => {
  if (confirm("Çıkış yapılsın mı?")) signOut(auth);
};

let unsubs = [];
function stopListeners() {
  unsubs.forEach((u) => u());
  unsubs = [];
}

let routing = false;
async function route(user) {
  if (routing) return;
  routing = true;
  try {
    stopListeners();
    if (!user) return show("auth");
    show("loading");
    if (await isMember(user.uid)) {
      await enterChat(user);
    } else {
      $("uidBox").textContent = user.uid;
      show("pending");
    }
  } finally {
    routing = false;
  }
}
onAuthStateChanged(auth, (user) => route(user));

// ---- Sohbet ----
let names = {};
let lastDocs = [];
let firstLoad = true;

async function enterChat(user) {
  const myName = user.displayName || (user.email || "").split("@")[0];
  await setDoc(doc(db, "users", user.uid), { name: myName, updatedAt: serverTimestamp() }, { merge: true })
    .catch(() => {});

  // Grup odası yoksa oluştur
  const roomRef = doc(db, "rooms", ROOM);
  try {
    const r = await getDoc(roomRef);
    if (!r.exists()) throw new Error("yok");
  } catch {
    await setDoc(roomRef, { type: "group", members: [user.uid], createdAt: serverTimestamp() }).catch(() => {});
  }

  show("chat");
  updateNotifBtn();
  firstLoad = true;

  unsubs.push(onSnapshot(collection(db, "users"), (snap) => {
    names = {};
    snap.forEach((d) => (names[d.id] = d.data().name || "?"));
    $("subtitle").textContent = `${snap.size} kişi`;
    render(lastDocs);
  }));

  const q = query(collection(db, "rooms", ROOM, "messages"), orderBy("createdAt"), limitToLast(300));
  unsubs.push(onSnapshot(q, (snap) => {
    lastDocs = snap.docs.map((d) => ({ id: d.id, ...d.data({ serverTimestamps: "estimate" }) }));
    if (!firstLoad) {
      snap.docChanges().forEach((ch) => {
        if (ch.type === "added" && !ch.doc.metadata.hasPendingWrites) {
          const m = ch.doc.data();
          if (m.senderId !== auth.currentUser?.uid) notify(m);
        }
      });
    }
    firstLoad = false;
    render(lastDocs);
  }, (err) => toast("Mesajlar yüklenemedi: " + err.code)));
}

function render(msgs) {
  const box = $("messages");
  const nearBottom = box.scrollHeight - box.scrollTop - box.clientHeight < 120;
  box.textContent = "";
  if (!msgs.length) {
    const e = document.createElement("div");
    e.className = "empty muted";
    e.textContent = "Henüz mesaj yok. İlk mesajı sen at!";
    box.append(e);
    return;
  }
  const me = auth.currentUser?.uid;
  let prevSender = null, prevDay = null;
  for (const m of msgs) {
    const date = m.createdAt?.toDate ? m.createdAt.toDate() : new Date();
    const day = date.toDateString();
    if (day !== prevDay) {
      const sep = document.createElement("div");
      sep.className = "day";
      sep.textContent = dayLabel(date);
      box.append(sep);
      prevDay = day;
      prevSender = null;
    }
    const mine = m.senderId === me;
    const el = document.createElement("div");
    el.className = "msg " + (mine ? "mine" : "theirs") + (prevSender === m.senderId ? " cont" : "");
    if (!mine && prevSender !== m.senderId) {
      const n = document.createElement("div");
      n.className = "name";
      n.style.color = colorFor(m.senderId || "x");
      n.textContent = names[m.senderId] || "Biri";
      el.append(n);
    }
    const t = document.createElement("div");
    t.className = "text";
    t.textContent = m.text;
    const tm = document.createElement("span");
    tm.className = "time";
    tm.textContent = timeFmt.format(date);
    t.append(tm);
    el.append(t);
    if (mine) attachDelete(el, m.id);
    box.append(el);
    prevSender = m.senderId;
  }
  if (nearBottom || firstLoad) box.scrollTop = box.scrollHeight;
}

function attachDelete(el, id) {
  let timer;
  const ask = () => {
    if (confirm("Bu mesaj herkesten silinsin mi?")) {
      deleteDoc(doc(db, "rooms", ROOM, "messages", id)).catch(() => toast("Silinemedi"));
    }
  };
  el.addEventListener("contextmenu", (e) => { e.preventDefault(); ask(); });
  el.addEventListener("touchstart", () => { timer = setTimeout(ask, 600); }, { passive: true });
  ["touchend", "touchmove", "touchcancel"].forEach((ev) =>
    el.addEventListener(ev, () => clearTimeout(timer), { passive: true }));
}

// ---- Mesaj gönderme ----
const input = $("msgInput");
function grow() {
  input.style.height = "auto";
  input.style.height = Math.min(input.scrollHeight, 140) + "px";
}
input.addEventListener("input", grow);
input.addEventListener("keydown", (e) => {
  const touch = matchMedia("(pointer: coarse)").matches;
  if (e.key === "Enter" && !e.shiftKey && !touch) {
    e.preventDefault();
    $("sendForm").requestSubmit();
  }
});
$("sendForm").onsubmit = async (e) => {
  e.preventDefault();
  const text = input.value.trim();
  if (!text || !auth.currentUser) return;
  input.value = "";
  grow();
  input.focus();
  try {
    await addDoc(collection(db, "rooms", ROOM, "messages"), {
      text,
      senderId: auth.currentUser.uid,
      createdAt: serverTimestamp()
    });
  } catch (err) {
    input.value = text;
    toast("Gönderilemedi: " + err.code);
  }
};

// ---- Bildirimler (uygulama açıkken / arka plandayken) ----
function updateNotifBtn() {
  const ok = "Notification" in window && Notification.permission === "granted";
  $("notifBtn").classList.toggle("hidden", ok || !("Notification" in window));
}
$("notifBtn").onclick = async () => {
  if (!("Notification" in window)) return toast("Bu cihaz bildirimi desteklemiyor");
  const p = await Notification.requestPermission();
  toast(p === "granted" ? "Bildirimler açıldı" : "Bildirim izni verilmedi");
  updateNotifBtn();
};
function notify(m) {
  if (!document.hidden) return;
  if (!("Notification" in window) || Notification.permission !== "granted") return;
  const title = names[m.senderId] || "Çember";
  const opts = { body: m.text, icon: "icon-192.png", badge: "icon-192.png", tag: "cember" };
  if (swReg) swReg.showNotification(title, opts).catch(() => {});
  else try { new Notification(title, opts); } catch {}
}
