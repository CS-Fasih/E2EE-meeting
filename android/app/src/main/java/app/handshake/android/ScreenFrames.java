package app.handshake.android;

import android.os.SystemClock;

/**
 * The newest captured screen frame, kept in memory only, and a way to tell
 * the web app what the screen capture is doing.
 *
 * The page pulls frames itself: it asks for "a frame newer than N" and the
 * request waits until one exists. That keeps the main thread out of the
 * per-frame path and keeps working while the app is in the background,
 * which is exactly when people share their screen.
 */
final class ScreenFrames {

    interface Listener {
        void onScreenEvent(String event, int a, int b);
    }

    /** One JPEG frame; width and height are the visible part (the JPEG may carry row padding on the right). */
    static final class Frame {
        static final Frame NONE = new Frame(null, 0, 0, 0);
        static final Frame ENDED = new Frame(null, 0, 0, 0);

        final byte[] jpeg;
        final int seq;
        final int width;
        final int height;

        Frame(byte[] jpeg, int seq, int width, int height) {
            this.jpeg = jpeg;
            this.seq = seq;
            this.width = width;
            this.height = height;
        }
    }

    private static final Object lock = new Object();
    private static Frame latest;
    private static int seq;
    private static boolean active;

    static volatile int width;
    static volatile int height;
    static volatile Listener listener;

    private ScreenFrames() {
    }

    static void begin() {
        synchronized (lock) {
            active = true;
            latest = null;
        }
    }

    static void end() {
        synchronized (lock) {
            active = false;
            latest = null;
            lock.notifyAll();
        }
    }

    static void publish(byte[] jpeg, int w, int h) {
        synchronized (lock) {
            if (!active) return;
            latest = new Frame(jpeg, ++seq, w, h);
            lock.notifyAll();
        }
    }

    /** Waits up to timeoutMs for a frame newer than after. NONE on timeout, ENDED when not presenting. */
    static Frame next(int after, long timeoutMs) {
        long deadline = SystemClock.uptimeMillis() + timeoutMs;
        synchronized (lock) {
            while (active && (latest == null || latest.seq <= after)) {
                long left = deadline - SystemClock.uptimeMillis();
                if (left <= 0) return Frame.NONE;
                try {
                    lock.wait(left);
                } catch (InterruptedException e) {
                    Thread.currentThread().interrupt();
                    return Frame.NONE;
                }
            }
            return active ? latest : Frame.ENDED;
        }
    }

    static void emit(String event, int a, int b) {
        Listener l = listener;
        if (l != null) l.onScreenEvent(event, a, b);
    }
}
