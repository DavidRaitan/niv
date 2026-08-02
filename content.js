(function () {
  let panel;
  let utterance;
  let voices = [];
  let selectedVoiceIndex = 0;
  let selectedRate = 1;

  // Load saved preferences
  chrome.storage.local.get(["voiceIndex", "rate"], ({ voiceIndex, rate }) => {
    selectedVoiceIndex = voiceIndex ?? 0;
    selectedRate = rate ?? 1;
  });

  function getPageText() {
    return Array.from(document.body.querySelectorAll("p, h1, h2, h3, h4, h5, h6, li"))
      .map(el => el.innerText)
      .join("\n");
  }

  function populateVoices() {
    voices = speechSynthesis.getVoices();
    let samanthaIndex = voices.findIndex(v => v.name.toLowerCase().includes("samantha"));
    if (samanthaIndex > 1) {
      let temp = voices[1];
      voices[1] = voices[samanthaIndex];
      voices[samanthaIndex] = temp;
    }
  }

  function createPanel() {
    if (document.getElementById("my-floating-panel")) return;

    panel = document.createElement("div");
    panel.id = "my-floating-panel";
    panel.innerHTML = `
      <div style="background:#444; color:white; padding:5px; cursor:move;">
        Drag Me ✨ <button id="closeBtn" style="float:right;">x</button>
      </div>
      <div style="padding:10px;">
        <div>
          <label>Voice:</label>
          <select id="voiceSelect"></select>
        </div>
        <div>
          <label>Speed:</label>
          <input type="number" id="rateInput" min="0.1" max="5" step="0.1" value="${selectedRate}" style="width:50px;">
        </div>
        <div style="margin-top:5px;">
          <button id="playBtn">Play</button>
          <button id="pauseBtn">Pause</button>
          <button id="stopBtn">Stop</button>
        </div>
      </div>
    `;

    Object.assign(panel.style, {
      position: "fixed",
      top: "100px",
      left: "100px",
      width: "250px",
      background: "white",
      border: "1px solid #ccc",
      borderRadius: "8px",
      boxShadow: "0 4px 8px rgba(0,0,0,0.2)",
      zIndex: "999999"
    });

    document.body.appendChild(panel);

    // Close button
    document.getElementById("closeBtn").addEventListener("click", async () => {
      panel.remove();
      panel = null;
      await chrome.storage.local.set({ panelEnabled: false });
      speechSynthesis.cancel();
    });

    // Populate voice select
    populateVoices();
    const voiceSelect = document.getElementById("voiceSelect");
    voices.forEach((v, i) => {
      let option = document.createElement("option");
      option.value = i;
      option.text = v.name;
      voiceSelect.add(option);
    });
    voiceSelect.selectedIndex = selectedVoiceIndex;

    voiceSelect.addEventListener("change", async () => {
      selectedVoiceIndex = voiceSelect.selectedIndex;
      await chrome.storage.local.set({ voiceIndex: selectedVoiceIndex });
    });

    // Playback speed
    const rateInput = document.getElementById("rateInput");
    rateInput.addEventListener("change", async () => {
      let val = parseFloat(rateInput.value);
      if (isNaN(val) || val < 0.1) val = 0.1;
      if (val > 5) val = 5;
      selectedRate = val;
      rateInput.value = val;
      await chrome.storage.local.set({ rate: selectedRate });
    });

    // TTS controls
    document.getElementById("playBtn").addEventListener("click", () => {
      if (speechSynthesis.speaking) return;
      const text = getPageText();
      if (!text) return;
      utterance = new SpeechSynthesisUtterance(text);
      utterance.rate = selectedRate;
      if (voices[selectedVoiceIndex]) utterance.voice = voices[selectedVoiceIndex];
      speechSynthesis.speak(utterance);
    });

    document.getElementById("pauseBtn").addEventListener("click", () => {
      if (speechSynthesis.speaking) speechSynthesis.pause();
    });

    document.getElementById("stopBtn").addEventListener("click", () => {
      if (speechSynthesis.speaking) speechSynthesis.cancel();
    });

    // Drag logic
    let header = panel.firstElementChild;
    let offsetX, offsetY, isDown = false;
    header.addEventListener("mousedown", e => {
      isDown = true;
      offsetX = e.clientX - panel.offsetLeft;
      offsetY = e.clientY - panel.offsetTop;
      header.style.cursor = "grabbing";
    });
    document.addEventListener("mouseup", () => { isDown = false; header.style.cursor = "move"; });
    document.addEventListener("mousemove", e => {
      if (!isDown) return;
      panel.style.left = e.clientX - offsetX + "px";
      panel.style.top = e.clientY - offsetY + "px";
    });
  }

  function removePanel() {
    if (panel) {
      panel.remove();
      panel = null;
      speechSynthesis.cancel();
    }
  }

  document.addEventListener("toggle-panel", (e) => {
    if (e.detail) createPanel();
    else removePanel();
  });

  // Restore panel on page load
  chrome.storage.local.get("panelEnabled").then(({ panelEnabled }) => {
    if (panelEnabled) createPanel();
  });

  // Ensure voices are loaded
  if (speechSynthesis.onvoiceschanged !== undefined) {
    speechSynthesis.onvoiceschanged = populateVoices;
  }
})();
