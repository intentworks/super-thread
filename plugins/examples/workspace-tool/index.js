const { env, files, http, storage, terminal } = window.superthread;
const text = document.querySelector("#text");
const status = document.querySelector("#status");
const buttons = [...document.querySelectorAll("button")];

function action(id, perform) {
  document.getElementById(id).addEventListener("click", async () => {
    buttons.forEach(button => { button.disabled = true; });
    status.textContent = "";
    try { status.textContent = (await perform()) ?? ""; }
    catch (error) { status.textContent = error.message; }
    finally { buttons.forEach(button => { button.disabled = false; }); }
  });
}

action("open", async () => {
  const file = await files.pickFile();
  if (!file) return;
  text.value = await files.readText(file);
  await storage.set("lastOpened", file.name);
  return `Opened ${file.name}`;
});

action("request", async () => {
  if (!env.API_URL) throw new Error("Set API_URL and authorize its origin in Settings → Plugins.");
  const response = await http.request({
    url: env.API_URL, method: "POST",
    headers: env.API_KEY ? { Authorization: `Bearer ${env.API_KEY}` } : {},
    json: { text: text.value }
  });
  if (response.status >= 400) throw new Error(`HTTP ${response.status}`);
  text.value = await response.text();
  return `HTTP ${response.status}`;
});

action("save", async () => {
  const file = await files.pickSaveFile();
  if (!file) return;
  await files.writeText(file, text.value);
  await storage.set("lastSaved", file.name);
  return `Saved ${file.name}`;
});

action("paste", async () => {
  if (await terminal.paste(text.value)) return "Pasted into terminal.";
});

storage.get("lastSaved").then(name => {
  if (typeof name === "string") status.textContent = `Last saved ${name}`;
}).catch(error => { status.textContent = error.message; });
