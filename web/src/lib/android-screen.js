// Screen sharing inside the Android app.
//
// Android's WebView has no getDisplayMedia, so the app captures the screen
// natively (MediaProjection, after the system's consent dialog) and keeps the
// newest frame in memory. This module pulls those frames and turns them into
// an ordinary video track, which is then end-to-end encrypted and sent exactly
// like a camera or desktop screen share.
//
// The frames go straight into a generated track (no canvas) where the WebView
// supports it. A canvas only produces frames while the page is being drawn,
// and the page is hidden while someone shows another app, which made the
// share stall and jump.

const android = typeof window !== 'undefined' ? window.HandshakeAndroid : null;
let session = null;

export function androidCanShare() {
  return !!(android && android.startScreenShare);
}

const wait = (ms) => new Promise((r) => setTimeout(r, ms));

function makeSink() {
  if (typeof MediaStreamTrackGenerator === 'function' && typeof VideoFrame === 'function') {
    try {
      // Make sure this WebView can build frames from images before relying on it.
      const probe = document.createElement('canvas');
      probe.width = probe.height = 2;
      probe.getContext('2d').fillRect(0, 0, 2, 2);
      new VideoFrame(probe, { timestamp: 0 }).close();
      const track = new MediaStreamTrackGenerator({ kind: 'video' });
      const writer = track.writable.getWriter();
      return {
        track,
        push(bmp) {
          // Drop the frame rather than queue it when the encoder is behind: late frames are worse than fewer frames.
          if (writer.desiredSize !== null && writer.desiredSize <= 0) return;
          let frame;
          try {
            frame = new VideoFrame(bmp, { timestamp: Math.round(performance.now() * 1000) });
          } catch {
            return;
          }
          writer.write(frame).then(
            () => frame.close(),
            () => frame.close(),
          );
        },
        close() {
          writer.close().catch(() => {});
        },
      };
    } catch {}
  }
  const canvas = document.createElement('canvas');
  canvas.width = 2;
  canvas.height = 2;
  const ctx = canvas.getContext('2d', { alpha: false });
  const track = canvas.captureStream(0).getVideoTracks()[0];
  return {
    track,
    push(bmp) {
      if (canvas.width !== bmp.width || canvas.height !== bmp.height) {
        canvas.width = bmp.width;
        canvas.height = bmp.height;
      }
      ctx.drawImage(bmp, 0, 0);
      if (track.requestFrame) track.requestFrame();
    },
    close() {},
  };
}

/**
 * Asks Android for permission and starts capturing.
 * @param {() => void} onStopped called if sharing ends from outside the app
 * @returns {Promise<MediaStreamTrack>}
 */
export function startAndroidScreen(onStopped) {
  return new Promise((resolve, reject) => {
    if (session) return reject(new Error('already sharing'));
    let sink = null;
    let running = false;
    let settled = false;
    let keepAlive = 0;
    let last = null;
    let lastAt = 0;

    const present = (bmp) => {
      if (last) last.close();
      last = bmp;
      lastAt = performance.now();
      sink.push(bmp);
    };

    // Ask for the next frame; the app answers as soon as the screen changes.
    const pull = async () => {
      let seq = 0;
      let failures = 0;
      while (running) {
        let res;
        try {
          res = await fetch('/__screen/frame?after=' + seq, { cache: 'no-store' });
        } catch {
          if (++failures > 20) break;
          await wait(100);
          continue;
        }
        failures = 0;
        if (res.status === 410) break;
        if (res.status !== 200) {
          if (res.status !== 204) await wait(100);
          continue;
        }
        seq = Number(res.headers.get('X-Seq')) || seq + 1;
        const w = Number(res.headers.get('X-Width')) || 0;
        const hgt = Number(res.headers.get('X-Height')) || 0;
        let bmp;
        try {
          const blob = await res.blob();
          bmp = w && hgt ? await createImageBitmap(blob, 0, 0, w, hgt) : await createImageBitmap(blob);
        } catch {
          continue;
        }
        if (!running) {
          bmp.close();
          break;
        }
        try {
          present(bmp);
        } catch {}
      }
    };

    const cleanup = () => {
      running = false;
      clearInterval(keepAlive);
      session = null;
      window.__handshakeScreen = null;
      if (last) last.close();
      last = null;
      if (sink) sink.close();
    };

    const stop = () => {
      try {
        android.stopScreenShare();
      } catch {}
      const track = sink && sink.track;
      cleanup();
      if (track) track.stop();
    };

    window.__handshakeScreen = (event) => {
      if (event === 'started' && !settled) {
        settled = true;
        sink = makeSink();
        sink.track.contentHint = 'detail';
        running = true;
        pull();
        // A still screen produces no new frames; resend the last one now and
        // then so people who join later still see it.
        keepAlive = setInterval(() => {
          if (last && performance.now() - lastAt > 900) sink.push(last);
        }, 1000);
        session = { stop };
        resolve(sink.track);
      } else if (event === 'denied' && !settled) {
        settled = true;
        cleanup();
        const err = new Error('Screen sharing was not allowed');
        err.name = 'NotAllowedError';
        reject(err);
      } else if (event === 'stopped') {
        const wasSettled = settled;
        cleanup();
        if (!wasSettled) {
          settled = true;
          reject(new Error('stopped'));
        } else if (onStopped) onStopped();
      }
    };

    try {
      android.startScreenShare();
    } catch (err) {
      cleanup();
      reject(err);
    }
  });
}

export function stopAndroidScreen() {
  if (session) session.stop();
}
