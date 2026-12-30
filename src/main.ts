import { invoke } from "@tauri-apps/api/core";
import { open } from "@tauri-apps/plugin-dialog";
import { openUrl } from "@tauri-apps/plugin-opener";
import "./styles.css";

type Track = {
  path: string;
  name: string;
};

type SpotifyPlaylist = {
  id: string;
  name: string;
  description?: string;
  tracks?: { total: number };
  external_urls?: { spotify?: string };
};

type SpotifyTrack = {
  id: string;
  name: string;
  artists?: { name: string }[];
  album?: { name: string };
  external_urls?: { spotify?: string };
  is_local?: boolean;
};

type SpotifyTokenResponse = {
  access_token: string;
  refresh_token?: string;
  expires_in: number;
};

const $ = <T extends HTMLElement>(id: string) =>
  document.getElementById(id) as T;

const audioElements = {
  play: $("play-button"),
  stop: $("stop-button"),
  previous: $("previous-button"),
  next: $("next-button"),
  import: $("import-button"),
  emptyImport: $("empty-import-button"),
  volume: $("volume") as HTMLInputElement,
  library: $("library-list"),
};

const SPOTIFY_CLIENT_ID = "898bf246b7384ceca4443654d258e511";
const SPOTIFY_REDIRECT_URI = "http://127.0.0.1:43821/callback";
const SPOTIFY_SCOPE = "playlist-read-private";

let tracks: Track[] = [];
let currentIndex = -1;
let isPlaying = false;
let isPaused = false;

let spotifyAccessToken = "";
let spotifyRefreshToken = "";
let spotifyVerifier = "";
let spotifyState = "";
let spotifyPollId: number | undefined;
let spotifyPlaylists: SpotifyPlaylist[] = [];
let selectedSpotifyTracks: SpotifyTrack[] = [];

function setStatus(message: string) {
  $("track-status").textContent = message;
}

function setPlaying(playing: boolean) {
  isPlaying = playing;
  audioElements.play.textContent = playing ? "Ⅱ" : "▶";
}

function renderLibrary() {
  audioElements.library.innerHTML = "";

  $("empty-state").classList.toggle("hidden", tracks.length > 0);

  tracks.forEach((track, index) => {
    const card = document.createElement("div");

    card.className = "track-card";
    card.tabIndex = 0;
    card.setAttribute("role", "button");
    card.setAttribute("aria-pressed", String(index === currentIndex));

    if (index === currentIndex) card.classList.add("active");

    const artwork = document.createElement("div");
    artwork.className = "small-art";
    artwork.textContent = "♫";

    const info = document.createElement("div");
    info.className = "track-card-info";

    const title = document.createElement("strong");
    title.textContent = track.name;

    const subtitle = document.createElement("span");
    subtitle.textContent = index === currentIndex
      ? isPlaying ? "Now playing" : isPaused ? "Paused" : "Selected"
      : "Local file";

    info.append(title, subtitle);

    const indicator = document.createElement("span");
    indicator.className = "playing-indicator";
    indicator.textContent = index === currentIndex && isPlaying ? "●" : "";

    card.append(artwork, info, indicator);

    card.addEventListener("click", () => playTrack(index));
    card.addEventListener("keydown", (event) => {
      if (event.key === "Enter" || event.key === " ") {
        event.preventDefault();
        playTrack(index);
      }
    });

    audioElements.library.appendChild(card);
  });
}

async function playTrack(index: number) {
  const track = tracks[index];
  if (!track) return;

  currentIndex = index;
  isPaused = false;

  $("track-title").textContent = track.name;
  setStatus("Loading audio...");
  renderLibrary();

  try {
    await invoke("play_file", { path: track.path });
    setPlaying(true);
    setStatus("Playing from your computer");
    renderLibrary();
  } catch (error) {
    console.error(error);
    setPlaying(false);
    setStatus(`Playback error: ${String(error)}`);
    renderLibrary();
  }
}

async function importMusic() {
  try {
    const selected = await open({
      multiple: true,
      filters: [{
        name: "Audio files",
        extensions: ["mp3", "wav", "flac", "ogg"],
      }],
    });

    if (!selected) return;

    const files = Array.isArray(selected) ? selected : [selected];

    const newTracks = files
      .filter(path => !tracks.some(track => track.path === path))
      .map(path => ({
        path,
        name: path.split(/[\\/]/).pop() || "Unknown song",
      }));

    if (newTracks.length === 0) {
      setStatus("Those songs are already in your library");
      return;
    }

    tracks.push(...newTracks);
    renderLibrary();

    if (currentIndex === -1) {
      await playTrack(0);
    } else {
      setStatus(`${newTracks.length} song(s) imported`);
    }
  } catch (error) {
    console.error(error);
    setStatus(`Import error: ${String(error)}`);
  }
}

async function togglePlayback() {
  if (currentIndex === -1) {
    if (tracks.length > 0) {
      await playTrack(0);
    } else {
      await importMusic();
    }
    return;
  }

  try {
    if (isPlaying) {
      await invoke("pause_audio");
      isPaused = true;
      setPlaying(false);
      setStatus("Paused");
    } else if (isPaused) {
      await invoke("resume_audio");
      isPaused = false;
      setPlaying(true);
      setStatus("Playing from your computer");
    } else {
      await playTrack(currentIndex);
      return;
    }

    renderLibrary();
  } catch (error) {
    setStatus(`Playback error: ${String(error)}`);
  }
}

async function stopPlayback() {
  try {
    await invoke("stop_audio");

    currentIndex = -1;
    isPaused = false;
    setPlaying(false);

    $("track-title").textContent = "Nothing playing";
    setStatus("Your local music player");

    renderLibrary();
  } catch (error) {
    setStatus(`Playback error: ${String(error)}`);
  }
}

function nextTrack() {
  if (tracks.length === 0) return;
  const nextIndex = currentIndex === -1 ? 0 : (currentIndex + 1) % tracks.length;
  playTrack(nextIndex);
}

function previousTrack() {
  if (tracks.length === 0) return;

  const previousIndex = currentIndex === -1
    ? tracks.length - 1
    : (currentIndex - 1 + tracks.length) % tracks.length;

  playTrack(previousIndex);
}

// ---------------- SPOTIFY ----------------

function randomString(length: number): string {
  const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-._~";
  const bytes = crypto.getRandomValues(new Uint8Array(length));

  return Array.from(bytes, byte => alphabet[byte % alphabet.length]).join("");
}

function base64Url(bytes: Uint8Array): string {
  let binary = "";
  bytes.forEach(byte => binary += String.fromCharCode(byte));

  return btoa(binary)
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");
}

async function createCodeChallenge(verifier: string): Promise<string> {
  const data = new TextEncoder().encode(verifier);
  const digest = await crypto.subtle.digest("SHA-256", data);
  return base64Url(new Uint8Array(digest));
}

function spotifyStatus(message: string) {
  $("spotify-status").textContent = message;
}

async function startSpotifyLogin() {
  try {
    spotifyVerifier = randomString(64);
    spotifyState = randomString(32);

    const challenge = await createCodeChallenge(spotifyVerifier);

    await invoke("start_spotify_callback");

    const authorizationUrl = new URL("https://accounts.spotify.com/authorize");

    authorizationUrl.search = new URLSearchParams({
      client_id: SPOTIFY_CLIENT_ID,
      response_type: "code",
      redirect_uri: SPOTIFY_REDIRECT_URI,
      code_challenge_method: "S256",
      code_challenge: challenge,
      state: spotifyState,
      scope: SPOTIFY_SCOPE,
    }).toString();

    await openUrl(authorizationUrl.toString());

    spotifyStatus("Waiting for Spotify authorization...");

    if (spotifyPollId !== undefined) {
      window.clearInterval(spotifyPollId);
    }

    const startedAt = Date.now();

    spotifyPollId = window.setInterval(async () => {
      try {
        const callback = await invoke<string | null>("take_spotify_callback");

        if (!callback) {
          if (Date.now() - startedAt > 180_000) {
            window.clearInterval(spotifyPollId);
            spotifyPollId = undefined;
            spotifyStatus("Login timed out. Please try again.");
          }
          return;
        }

        window.clearInterval(spotifyPollId);
        spotifyPollId = undefined;

        await finishSpotifyLogin(callback);
      } catch (error) {
        if (spotifyPollId !== undefined) {
          window.clearInterval(spotifyPollId);
          spotifyPollId = undefined;
        }
        spotifyStatus(`Spotify login error: ${String(error)}`);
      }
    }, 400);
  } catch (error) {
    spotifyStatus(`Could not start Spotify login: ${String(error)}`);
  }
}

async function finishSpotifyLogin(callback: string) {
  const params = new URLSearchParams(callback);

  const returnedState = params.get("state");
  const code = params.get("code");
  const error = params.get("error");

  if (error) throw new Error(`Spotify authorization failed: ${error}`);
  if (!code) throw new Error("Spotify did not return an authorization code.");
  if (returnedState !== spotifyState) {
    throw new Error("Spotify state validation failed.");
  }

  const body = new URLSearchParams({
    grant_type: "authorization_code",
    code,
    redirect_uri: SPOTIFY_REDIRECT_URI,
    client_id: SPOTIFY_CLIENT_ID,
    code_verifier: spotifyVerifier,
  });

  const response = await fetch("https://accounts.spotify.com/api/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body,
  });

  if (!response.ok) {
    throw new Error(`Token exchange failed (${response.status}): ${await response.text()}`);
  }

  const token = await response.json() as SpotifyTokenResponse;

  spotifyAccessToken = token.access_token;
  spotifyRefreshToken = token.refresh_token || "";

  spotifyStatus("Connected to Spotify. Loading your playlists...");
  await loadSpotifyPlaylists();
}

async function refreshSpotifyToken() {
  if (!spotifyRefreshToken) {
    throw new Error("Spotify session expired. Please reconnect.");
  }

  const body = new URLSearchParams({
    grant_type: "refresh_token",
    refresh_token: spotifyRefreshToken,
    client_id: SPOTIFY_CLIENT_ID,
  });

  const response = await fetch("https://accounts.spotify.com/api/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body,
  });

  if (!response.ok) {
    throw new Error("Could not refresh Spotify session. Please reconnect.");
  }

  const token = await response.json() as SpotifyTokenResponse;
  spotifyAccessToken = token.access_token;

  if (token.refresh_token) {
    spotifyRefreshToken = token.refresh_token;
  }
}

async function spotifyApi<T>(url: string): Promise<T> {
  let response = await fetch(url, {
    headers: { Authorization: `Bearer ${spotifyAccessToken}` },
  });

  if (response.status === 401) {
    await refreshSpotifyToken();

    response = await fetch(url, {
      headers: { Authorization: `Bearer ${spotifyAccessToken}` },
    });
  }

  if (!response.ok) {
    throw new Error(`Spotify API error (${response.status}): ${await response.text()}`);
  }

  return await response.json() as T;
}

async function loadSpotifyPlaylists() {
  try {
    const all: SpotifyPlaylist[] = [];
    let offset = 0;

    while (true) {
      const page = await spotifyApi<{
        items: SpotifyPlaylist[];
        next: string | null;
      }>(
        `https://api.spotify.com/v1/me/playlists?limit=50&offset=${offset}`
      );

      all.push(...page.items);

      if (!page.next || page.items.length === 0) break;
      offset += page.items.length;
    }

    spotifyPlaylists = all;
    renderSpotifyPlaylists();

    spotifyStatus(`${all.length} playlist(s) loaded from Spotify.`);
  } catch (error) {
    spotifyStatus(`Could not load playlists: ${String(error)}`);
  }
}

function renderSpotifyPlaylists() {
  const container = $("spotify-playlists");
  container.innerHTML = "";

  if (spotifyPlaylists.length === 0) {
    container.textContent = "No playlists found.";
    return;
  }

  spotifyPlaylists.forEach(playlist => {
    const card = document.createElement("div");
    card.className = "track-card";

    const info = document.createElement("div");
    info.className = "track-card-info";

    const title = document.createElement("strong");
    title.textContent = playlist.name;

    const subtitle = document.createElement("span");
    subtitle.textContent = `${playlist.tracks?.total ?? 0} tracks`;

    info.append(title, subtitle);

    const viewButton = document.createElement("button");
    viewButton.textContent = "View tracks";
    viewButton.addEventListener("click", () => loadSpotifyTracks(playlist));

    const spotifyButton = document.createElement("button");
    spotifyButton.textContent = "Spotify ↗";
    spotifyButton.addEventListener("click", () => {
      if (playlist.external_urls?.spotify) {
        openUrl(playlist.external_urls.spotify);
      }
    });

    card.append(info, viewButton, spotifyButton);
    container.appendChild(card);
  });
}

async function loadSpotifyTracks(playlist: SpotifyPlaylist) {
  try {
    spotifyStatus(`Loading "${playlist.name}"...`);
    selectedSpotifyTracks = [];

    let offset = 0;

    while (true) {
      const page = await spotifyApi<{
        items: {
          item?: SpotifyTrack | null;
          track?: SpotifyTrack | null;
        }[];
        next: string | null;
      }>(
        `https://api.spotify.com/v1/playlists/${encodeURIComponent(playlist.id)}/items?limit=50&offset=${offset}`
      );

      for (const entry of page.items) {
        const track = entry.item ?? entry.track;
        if (track && track.name && track.artists) {
          selectedSpotifyTracks.push(track);
        }
      }

      if (!page.next || page.items.length === 0) break;
      offset += page.items.length;
    }

    renderSpotifyTracks();
    spotifyStatus(`Loaded ${selectedSpotifyTracks.length} tracks from "${playlist.name}".`);
  } catch (error) {
    spotifyStatus(`Could not load playlist: ${String(error)}`);
  }
}

function normalizeName(value: string): string {
  return value
    .toLowerCase()
    .replace(/\.[^.]+$/, "")
    .replace(/\(.*?\)|\[.*?\]/g, "")
    .replace(/[^a-z0-9]/g, "");
}

function findLocalMatch(track: SpotifyTrack): number {
  const wanted = normalizeName(track.name);

  return tracks.findIndex(local => {
    const localName = normalizeName(local.name);
    return localName === wanted ||
      (wanted.length > 5 && localName.includes(wanted)) ||
      (localName.length > 5 && wanted.includes(localName));
  });
}

function renderSpotifyTracks() {
  const container = $("spotify-tracks");
  container.innerHTML = "";

  if (selectedSpotifyTracks.length === 0) {
    container.textContent = "This playlist has no available tracks.";
    return;
  }

  selectedSpotifyTracks.forEach(track => {
    const card = document.createElement("div");
    card.className = "track-card";

    const info = document.createElement("div");
    info.className = "track-card-info";

    const title = document.createElement("strong");
    title.textContent = track.name;

    const artist = track.artists?.map(item => item.name).join(", ") || "Unknown artist";
    const subtitle = document.createElement("span");
    subtitle.textContent = `${artist} · ${track.album?.name || "Unknown album"}`;

    info.append(title, subtitle);

    const localIndex = findLocalMatch(track);
    const matchButton = document.createElement("button");

    if (localIndex >= 0) {
      matchButton.textContent = "▶ Play local file";
      matchButton.addEventListener("click", () => playTrack(localIndex));
    } else {
      matchButton.textContent = "Not in local library";
      matchButton.disabled = true;
    }

    const spotifyButton = document.createElement("button");
    spotifyButton.textContent = "Spotify ↗";
    spotifyButton.disabled = !track.external_urls?.spotify;
    spotifyButton.addEventListener("click", () => {
      if (track.external_urls?.spotify) {
        openUrl(track.external_urls.spotify);
      }
    });

    card.append(info, matchButton, spotifyButton);
    container.appendChild(card);
  });
}

// ---------------- APP EVENTS ----------------

audioElements.play.addEventListener("click", togglePlayback);
audioElements.stop.addEventListener("click", stopPlayback);
audioElements.previous.addEventListener("click", previousTrack);
audioElements.next.addEventListener("click", nextTrack);
audioElements.import.addEventListener("click", importMusic);
audioElements.emptyImport.addEventListener("click", importMusic);

audioElements.volume.addEventListener("input", async () => {
  try {
    await invoke("set_volume", {
      volume: Number(audioElements.volume.value) / 100,
    });
  } catch (error) {
    console.error(error);
  }
});

$("spotify-connect").addEventListener("click", startSpotifyLogin);

renderLibrary();
