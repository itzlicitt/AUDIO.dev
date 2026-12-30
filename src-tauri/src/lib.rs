use rodio::{Decoder, OutputStream, Sink};
use std::{
    fs::File,
    io::{BufReader, Read, Write},
    net::TcpListener,
    sync::{
        atomic::{AtomicBool, Ordering},
        mpsc::{self, Sender},
        Arc, Mutex,
    },
    thread,
};
use tauri::State;

enum AudioCommand {
    Play(String, Sender<Result<(), String>>),
    Pause,
    Resume,
    Stop,
    Volume(f32),
}

struct PlayerState {
    sender: Sender<AudioCommand>,
}

impl PlayerState {
    fn new() -> Result<Self, String> {
        let (sender, receiver) = mpsc::channel();
        let (ready_sender, ready_receiver) = mpsc::channel();

        thread::spawn(move || {
            let (stream, stream_handle) = match OutputStream::try_default() {
                Ok(output) => output,
                Err(error) => {
                    let _ = ready_sender.send(Err(error.to_string()));
                    return;
                }
            };

            let _stream = stream;
            let _ = ready_sender.send(Ok(()));

            let mut sink: Option<Sink> = None;
            let mut volume = 0.8_f32;

            while let Ok(command) = receiver.recv() {
                match command {
                    AudioCommand::Play(path, response) => {
                        let result = (|| {
                            let file = File::open(&path)
                                .map_err(|e| format!("Cannot open file: {e}"))?;

                            let decoder = Decoder::new(BufReader::new(file))
                                .map_err(|e| format!("Cannot decode audio: {e}"))?;

                            if let Some(old_sink) = sink.take() {
                                old_sink.stop();
                            }

                            let new_sink = Sink::try_new(&stream_handle)
                                .map_err(|e| format!("Cannot create player: {e}"))?;

                            new_sink.set_volume(volume);
                            new_sink.append(decoder);
                            new_sink.play();

                            sink = Some(new_sink);
                            Ok(())
                        })();

                        let _ = response.send(result);
                    }
                    AudioCommand::Pause => {
                        if let Some(player) = &sink {
                            player.pause();
                        }
                    }
                    AudioCommand::Resume => {
                        if let Some(player) = &sink {
                            player.play();
                        }
                    }
                    AudioCommand::Stop => {
                        if let Some(player) = sink.take() {
                            player.stop();
                        }
                    }
                    AudioCommand::Volume(value) => {
                        volume = value.clamp(0.0, 1.0);
                        if let Some(player) = &sink {
                            player.set_volume(volume);
                        }
                    }
                }
            }
        });

        ready_receiver.recv().map_err(|e| e.to_string())??;
        Ok(Self { sender })
    }
}

#[derive(Default)]
struct SpotifyCallbackState {
    callback: Arc<Mutex<Option<String>>>,
    listening: Arc<AtomicBool>,
}

#[tauri::command]
fn start_spotify_callback(
    state: State<'_, SpotifyCallbackState>,
) -> Result<(), String> {
    state
        .listening
        .compare_exchange(false, true, Ordering::SeqCst, Ordering::SeqCst)
        .map_err(|_| "Spotify login is already waiting for a callback".to_string())?;

    let listener = match TcpListener::bind("127.0.0.1:43821") {
        Ok(listener) => listener,
        Err(error) => {
            state.listening.store(false, Ordering::SeqCst);
            return Err(format!("Could not start Spotify callback listener: {error}"));
        }
    };

    let callback = Arc::clone(&state.callback);
    let listening = Arc::clone(&state.listening);

    thread::spawn(move || {
        if let Some(Ok(mut stream)) = listener.incoming().next() {
            let mut buffer = [0_u8; 8192];

            if let Ok(size) = stream.read(&mut buffer) {
                let request = String::from_utf8_lossy(&buffer[..size]);

                if let Some(request_line) = request.lines().next() {
                    let path = request_line.split_whitespace().nth(1).unwrap_or("");

                    if let Some(query) = path.strip_prefix("/callback?") {
                        if let Ok(mut stored) = callback.lock() {
                            *stored = Some(query.to_string());
                        }
                    }
                }

                let response = concat!(
                    "HTTP/1.1 200 OK\r\n",
                    "Content-Type: text/html; charset=utf-8\r\n",
                    "Connection: close\r\n",
                    "\r\n",
                    "<!doctype html><html><body style='font-family:sans-serif;",
                    "background:#100d18;color:white;text-align:center;padding:60px'>",
                    "<h2>AUDIO.dev</h2>",
                    "<p>Spotify authorization received. You can return to AUDIO.dev.</p>",
                    "</body></html>"
                );

                let _ = stream.write_all(response.as_bytes());
            }
        }

        listening.store(false, Ordering::SeqCst);
    });

    Ok(())
}

#[tauri::command]
fn take_spotify_callback(
    state: State<'_, SpotifyCallbackState>,
) -> Result<Option<String>, String> {
    state
        .callback
        .lock()
        .map(|mut value| value.take())
        .map_err(|e| e.to_string())
}

#[tauri::command]
fn play_file(
    path: String,
    state: State<'_, Mutex<PlayerState>>,
) -> Result<(), String> {
    let (response_sender, response_receiver) = mpsc::channel();

    state
        .lock()
        .map_err(|e| e.to_string())?
        .sender
        .send(AudioCommand::Play(path, response_sender))
        .map_err(|e| e.to_string())?;

    response_receiver.recv().map_err(|e| e.to_string())?
}

#[tauri::command]
fn pause_audio(state: State<'_, Mutex<PlayerState>>) -> Result<(), String> {
    state.lock().map_err(|e| e.to_string())?
        .sender.send(AudioCommand::Pause)
        .map_err(|e| e.to_string())
}

#[tauri::command]
fn resume_audio(state: State<'_, Mutex<PlayerState>>) -> Result<(), String> {
    state.lock().map_err(|e| e.to_string())?
        .sender.send(AudioCommand::Resume)
        .map_err(|e| e.to_string())
}

#[tauri::command]
fn stop_audio(state: State<'_, Mutex<PlayerState>>) -> Result<(), String> {
    state.lock().map_err(|e| e.to_string())?
        .sender.send(AudioCommand::Stop)
        .map_err(|e| e.to_string())
}

#[tauri::command]
fn set_volume(
    volume: f32,
    state: State<'_, Mutex<PlayerState>>,
) -> Result<(), String> {
    state.lock().map_err(|e| e.to_string())?
        .sender.send(AudioCommand::Volume(volume))
        .map_err(|e| e.to_string())
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let player = PlayerState::new()
        .expect("Could not initialize audio output");

    tauri::Builder::default()
        .manage(Mutex::new(player))
        .manage(SpotifyCallbackState::default())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_opener::init())
        .invoke_handler(tauri::generate_handler![
            play_file,
            pause_audio,
            resume_audio,
            stop_audio,
            set_volume,
            start_spotify_callback,
            take_spotify_callback
        ])
        .run(tauri::generate_context!())
        .expect("Error while running AUDIO.dev");
}
