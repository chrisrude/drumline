export { HTTP_BASE_URL, solve_ws_url };

// The Worker (drumline-worker) serves both this client and its API.  In
// development, Vite passes /api on to it: see vite.config.js.
const HTTP_BASE_URL = '/api';

const solve_ws_url = (solve_id: string): string => {
    const { protocol, host } = window.location;
    const ws_protocol = protocol === 'https:' ? 'wss:' : 'ws:';
    return `${ws_protocol}//${host}${HTTP_BASE_URL}/solves/${encodeURIComponent(solve_id)}/ws`;
};
