import { WS_CLOSE_RESYNC } from '@chrisrude/drumline-lib';

export { ReconnectWsClient };
export type { WSClientEvent, WSClientEventCallback, WSClientEventType, WSClientStatus };

class ExponentialBackoffFactor {
    readonly c_min: number;
    readonly c_max: number;

    c: number;

    constructor(min: number, max: number) {
        this.c_min = min;
        this.c_max = max;
        this.c = min;
    }

    next(): number {
        const c = this._next_c();
        const exp_c = Math.pow(2, c);
        // return random number between 0 and exp_c
        return Math.floor(Math.random() * exp_c);
    }

    _next_c(): number {
        if (this.c === this.c_max) {
            return this.c;
        }
        this.c += 1;
        return this.c;
    }

    reset() {
        this.c = this.c_min;
    }
}
const RECONNECT_TIMEOUT_UNIT_MS: number = 100;

// a connection which lasts at least this long was a good one, so the next
// reconnect starts again from a short delay.  Without this, a server which
// accepts connections and then drops them would be hit at full speed.
const STABLE_CONNECTION_MS: number = 10_000;

type WSClientStatus = 'connecting' | 'connected' | 'disconnected' | 'reconnecting';

// 'stale' means that the server has told us to drop our copy of the solve.  We
// then reconnect, as after any other close.
type WSClientEventType = WSClientStatus | 'data' | 'stale';

interface WSClientEvent {
    type: WSClientEventType;
    message?: string;
}

type WSClientEventCallback = (event: WSClientEvent) => void;

type SetTimeoutType = ReturnType<typeof setTimeout>;

// a websocket client that automatically reconnects
class ReconnectWsClient {
    callback: WSClientEventCallback | null;
    connection_state: WSClientStatus;
    readonly factor: ExponentialBackoffFactor;

    readonly url: string;

    close_forever: boolean;
    connected_at_ms: number | null;
    reconnect_timeout: SetTimeoutType | null;

    ws: WebSocket | null;

    constructor(url: string) {
        this.url = url;
        this.callback = null;
        this.connection_state = 'disconnected';
        this.factor = new ExponentialBackoffFactor(0, 10);
        this.close_forever = false;
        this.connected_at_ms = null;
        this.reconnect_timeout = null;
        this.ws = null;
    }

    set_callback = (callback: WSClientEventCallback) => {
        this.callback = callback;
    };

    _fire_callback = (event: WSClientEvent) => {
        if (this.callback === null) {
            return;
        }
        this.callback(event);
    };

    _set_status = (status: WSClientStatus) => {
        this.connection_state = status;
        this._fire_callback({
            type: status
        });
    };

    schedule_reconnect = () => {
        this.clear_timeout();
        const total_timeout_ms = RECONNECT_TIMEOUT_UNIT_MS * this.factor.next();
        this.reconnect_timeout = setTimeout(this.connect, total_timeout_ms);
    };

    connect = () => {
        if (this.ws !== null) {
            return;
        }
        const ws = new WebSocket(this.url);
        this.ws = ws;

        // once we've moved on from a socket, ignore its events.  Its 'close'
        // can arrive after we've already opened the next one.
        ws.addEventListener('open', () => {
            if (this.ws !== ws) {
                return;
            }
            this.clear_timeout();
            this.connected_at_ms = Date.now();
            this._set_status('connected');
        });
        ws.addEventListener('message', (message: MessageEvent) => {
            if (this.ws !== ws) {
                return;
            }
            this._fire_callback({
                type: 'data',
                message: message.data
            });
        });
        ws.addEventListener('close', (event: CloseEvent) => {
            if (this.ws !== ws) {
                return;
            }
            if (event.code === WS_CLOSE_RESYNC) {
                this._fire_callback({ type: 'stale' });
            }
            this.reconnect();
        });
    };

    // drop the current connection, if any, and open a new one after a delay
    reconnect = () => {
        this._close_internal();
        if (this.close_forever) {
            return;
        }
        this.schedule_reconnect();
        this._set_status('reconnecting');
    };

    clear_timeout = () => {
        if (this.reconnect_timeout === null) {
            return;
        }
        clearTimeout(this.reconnect_timeout);
        this.reconnect_timeout = null;
    };

    close = () => {
        this.close_forever = true;
        this._close_internal();
        this._set_status('disconnected');
    };

    _close_internal = () => {
        this.clear_timeout();
        if (
            this.connected_at_ms !== null &&
            Date.now() - this.connected_at_ms >= STABLE_CONNECTION_MS
        ) {
            this.factor.reset();
        }
        this.connected_at_ms = null;
        if (this.ws === null) {
            return;
        }
        const ws = this.ws;
        this.ws = null;
        ws.close();
    };

    send = (message: string): boolean => {
        if (this.ws === null || this.ws.readyState !== WebSocket.OPEN) {
            console.log('Socket not connected');
            return false;
        }
        // if the socket is in OPEN, it will try to send the
        // message.
        // If the socket is in CONNECTING, it will throw an
        // InvalidStateError.
        // If the socket is in CLOSING or CLOSED, it will silently
        // drop the message.
        try {
            this.ws.send(message);
            return true;
        } catch (e) {
            console.log('Error sending message: ', e);
            return false;
        }
    };
}
