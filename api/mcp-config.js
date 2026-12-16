import { boardSettings } from '../lib/sday-board-oauth.js';

// 설정 → AI 연결 안내 화면이 읽는 공개 정보: 서버 주소와 앱별 클라이언트 ID.
// 클라이언트 ID는 공개 값이다. 서버 키, 데이터베이스 키, 콜백 같은 설정은 내보내지 않는다.
export default function mcpConfig(req, res) {
  if (req.method !== 'GET') return res.writeHead(405, { Allow: 'GET' }).end();
  if (process.env.SDAY_MCP_AUTH_MODE !== 'board') return res.writeHead(404, { 'Cache-Control': 'no-store' }).end();
  try {
    const cfg = boardSettings(process.env);
    const body = JSON.stringify({ resource: cfg.resource, clients: cfg.clients.map(c => ({ name: c.name, client: c.client })) });
    res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'public, max-age=300' }).end(body);
  } catch {
    res.writeHead(503, { 'Cache-Control': 'no-store' }).end();
  }
}
