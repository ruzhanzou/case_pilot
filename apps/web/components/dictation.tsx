"use client";

import { LoaderCircle, Mic, Square, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { transcribeAudio, type GenerationModelsDto } from "@/lib/casepilot-api";
import { speechWav } from "@/lib/speech-wav";
import { useI18n } from "@/lib/i18n";
import styles from "./dictation.module.css";

type Capture = {
  abort: AbortController;
  recorder?: MediaRecorder;
  stream?: MediaStream;
  timer?: number;
  limit?: number;
};

function release(capture: Capture) {
  window.clearInterval(capture.timer);
  window.clearTimeout(capture.limit);
  capture.stream?.getTracks().forEach(track => track.stop());
}

function discard(capture?: Capture) {
  if (!capture) return;
  capture.abort.abort();
  if (capture.recorder?.state === "recording") capture.recorder.stop();
  release(capture);
}

export function Dictation({ space, available, format, disabled, onBusy, onText }: {
  space: string; available?: boolean; disabled: boolean;
  format?: GenerationModelsDto["dictation_format"];
  onBusy: (active: boolean) => void; onText: (text: string) => void;
}) {
  const { pick } = useI18n();
  const capture = useRef<Capture | undefined>(undefined);
  const latest = useRef(onText);
  useEffect(() => { latest.current = onText; }, [onText]);
  const [phase, setPhase] = useState<"idle" | "permission" | "recording" | "transcribing">("idle");
  const [seconds, setSeconds] = useState(0);
  const [error, setError] = useState("");
  useEffect(() => () => {
    discard(capture.current);
    capture.current = undefined;
    onBusy(false);
  }, [onBusy, space]);

  const finish = (message = "") => {
    discard(capture.current);
    capture.current = undefined;
    setError(message);
    setPhase("idle");
    onBusy(false);
  };
  const start = async () => {
    if (capture.current || disabled) return;
    if (!available) {
      setError(pick("Dictation is not configured. Type your message instead.", "尚未配置转写服务，可继续输入文字。"));
      return;
    }
    if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === "undefined") {
      setError(pick("Use a browser with microphone access on HTTPS or localhost.", "请使用支持录音的浏览器，通过 HTTPS 或 localhost 访问。"));
      return;
    }
    const current: Capture = { abort: new AbortController() };
    const { signal } = current.abort;
    capture.current = current;
    setPhase("permission");
    onBusy(true);
    setError("");
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      current.stream = stream;
      if (signal.aborted) { release(current); return; }
      const mimeType = ["audio/webm;codecs=opus", "audio/mp4", "audio/ogg;codecs=opus", "audio/webm"]
        .find(type => MediaRecorder.isTypeSupported(type));
      if (!mimeType) { finish(pick("Unsupported recording format.", "当前浏览器不支持可转写的录音格式。")); return; }
      const recorder = new MediaRecorder(stream, { mimeType });
      current.recorder = recorder;
      const chunks: Blob[] = [];
      recorder.ondataavailable = event => { if (!signal.aborted && event.data.size) chunks.push(event.data); };
      recorder.onerror = () => { if (!signal.aborted) finish(pick("Recording failed.", "录音失败，请检查麦克风。")); };
      recorder.onstop = async () => {
        release(current);
        if (signal.aborted) return;
        const audio = new Blob(chunks, { type: mimeType });
        if (!audio.size || audio.size > 8 * 1024 * 1024) {
          finish(pick("Empty or oversized recording. Try a shorter message.", "录音为空或超过 8 MB，请重新录制。"));
          return;
        }
        setPhase("transcribing");
        try {
          const recording = format === "wav16" ? await speechWav(audio) : audio;
          if (signal.aborted) return;
          const { text } = await transcribeAudio(space, recording, signal);
          if (signal.aborted) return;
          latest.current(text);
          finish();
        } catch {
          if (!signal.aborted) finish(pick("Transcription failed. Your draft is unchanged.", "转写失败，已保留原有输入。"));
        }
      };
      recorder.start();
      setSeconds(0);
      setPhase("recording");
      const started = Date.now();
      current.timer = window.setInterval(() => setSeconds(Math.floor((Date.now() - started) / 1000)), 1000);
      current.limit = window.setTimeout(() => { if (recorder.state === "recording") recorder.stop(); }, 120_000);
    } catch {
      if (!signal.aborted) finish(pick("Check microphone access and try again.", "无法使用麦克风，请检查设备和录音权限。"));
    }
  };
  const stop = () => {
    const recorder = capture.current?.recorder;
    if (recorder?.state === "recording") recorder.stop();
  };
  const label = phase === "idle" ? pick("Dictate message", "语音输入") : phase === "permission"
    ? pick("Waiting for microphone", "等待麦克风授权") : phase === "transcribing"
      ? pick("Transcribing", "正在转写") : pick("Stop and transcribe", "停止并转写");
  return <span className={styles.capture}>
    <button type="button" className={styles.mic} aria-label={label}
      title={phase === "idle" ? pick("Record and transcribe into your draft (2 min max)", "录音并转写到输入框，最长 2 分钟") : label}
      disabled={phase === "idle" ? disabled : phase !== "recording"}
      onClick={phase === "idle" ? start : stop}>
      {phase === "idle" ? <Mic size={17} /> : phase === "recording"
        ? <><Square size={12} fill="currentColor" /><time>{Math.floor(seconds / 60)}:{String(seconds % 60).padStart(2, "0")}</time></>
        : <><LoaderCircle className="auth-spinner" size={14} />{label}</>}
    </button>
    {phase !== "idle" && <button type="button" aria-label={pick("Cancel dictation", "取消录音或转写")} onClick={() => finish()}><X size={14} /></button>}
    {error && <span role="alert" className={styles.error}>{error}
      <button type="button" aria-label={pick("Dismiss", "关闭提示")} onClick={() => setError("")}><X size={13} /></button>
    </span>}
  </span>;
}
