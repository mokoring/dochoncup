import { getDatabase } from "@netlify/database";
import { randomBytes, pbkdf2 as pbkdf2Callback, createHash, timingSafeEqual } from "node:crypto";
import { promisify } from "node:util";
const pbkdf2 = promisify(pbkdf2Callback);
const COOKIE = "dochoncup_session";
const DAY = 60 * 60 * 24;
const db = () => getDatabase();
const json = (data, status=200, extra={}) => new Response(JSON.stringify(data), {status, headers:{"content-type":"application/json; charset=utf-8", "cache-control":"no-store", ...extra}});
const cookie = (token, maxAge=DAY*14) => `${COOKIE}=${token}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=${maxAge}`;
const clearCookie = `${COOKIE}=; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=0`;
const getCookie = (req) => (req.headers.get("cookie")||"").split(";").map(x=>x.trim()).find(x=>x.startsWith(COOKIE+"="))?.slice(COOKIE.length+1) || "";
const hashToken = t => createHash("sha256").update(t).digest("hex");
async function passwordHash(password, salt=randomBytes(16).toString("hex")) { const out=await pbkdf2(password,salt,210000,32,"sha256"); return `${salt}:${out.toString("hex")}`; }
async function passwordOk(password, stored) { const [salt,hex]=String(stored||"").split(":"); if(!salt||!hex) return false; const got=await pbkdf2(password,salt,210000,32,"sha256"); const want=Buffer.from(hex,"hex"); return got.length===want.length && timingSafeEqual(got,want); }
async function init() {
 const d=db();
 await d.sql`CREATE TABLE IF NOT EXISTS users (id BIGSERIAL PRIMARY KEY, username TEXT NOT NULL UNIQUE, password_hash TEXT NOT NULL, display_name TEXT NOT NULL, role TEXT NOT NULL DEFAULT 'member', status TEXT NOT NULL DEFAULT 'pending', created_at TIMESTAMPTZ NOT NULL DEFAULT NOW())`;
 await d.sql`CREATE TABLE IF NOT EXISTS sessions (token_hash TEXT PRIMARY KEY, user_id BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE, expires_at TIMESTAMPTZ NOT NULL)`;
 await d.sql`CREATE TABLE IF NOT EXISTS players (id BIGSERIAL PRIMARY KEY, nickname TEXT NOT NULL UNIQUE, tier TEXT NOT NULL DEFAULT '미배치', score INTEGER NOT NULL DEFAULT 1000, main_lane TEXT NOT NULL DEFAULT '미정', sub_lane1 TEXT NOT NULL DEFAULT '미정', sub_lane2 TEXT NOT NULL DEFAULT '미정', note TEXT DEFAULT '')`;
 await d.sql`CREATE TABLE IF NOT EXISTS matches (id BIGSERIAL PRIMARY KEY, played_at DATE NOT NULL, winner TEXT NOT NULL CHECK(winner IN ('blue','red')), memo TEXT DEFAULT '', created_by BIGINT REFERENCES users(id), created_at TIMESTAMPTZ NOT NULL DEFAULT NOW())`;
 await d.sql`CREATE TABLE IF NOT EXISTS match_players (id BIGSERIAL PRIMARY KEY, match_id BIGINT NOT NULL REFERENCES matches(id) ON DELETE CASCADE, player_id BIGINT NOT NULL REFERENCES players(id), team TEXT NOT NULL CHECK(team IN ('blue','red')), lane TEXT NOT NULL, champion TEXT DEFAULT '', UNIQUE(match_id,player_id))`;
}
async function me(req) { const t=getCookie(req); if(!t) return null; const rows=await db().sql`SELECT u.id,u.username,u.display_name,u.role,u.status FROM sessions s JOIN users u ON u.id=s.user_id WHERE s.token_hash=${hashToken(t)} AND s.expires_at>NOW()`; return rows[0]||null; }
const body = async req => { try { return await req.json(); } catch { return {}; } };
const fail=(message,status=400)=>json({error:message},status);
export default async (req) => {
 try {
  await init();
  const url=new URL(req.url); const p=url.pathname.replace(/^\/api\/?/,"").split("/").filter(Boolean); const method=req.method;
  if(method==="GET" && p[0]==="status") {
   const count=await db().sql`SELECT COUNT(*)::int AS n FROM users`;
   const user=await me(req);
   const stats=user?await db().sql`SELECT (SELECT COUNT(*)::int FROM players) AS players,(SELECT COUNT(*)::int FROM matches) AS matches,(SELECT COUNT(*)::int FROM users WHERE status='pending') AS pending`:[];
   return json({needsSetup:Number(count[0].n)===0,user,stats:stats[0]||null});
  }
  if(method==="POST" && p[0]==="setup") {
   const x=await body(req); if(!x.username||!x.displayName||String(x.password||"").length<8) return fail("아이디, 표시 이름과 8자 이상의 비밀번호를 입력해 주세요.");
   const count=await db().sql`SELECT COUNT(*)::int AS n FROM users`; if(Number(count[0].n)!==0) return fail("최초 관리자 계정은 이미 생성됐습니다.",409);
   const h=await passwordHash(x.password); const rows=await db().sql`INSERT INTO users(username,password_hash,display_name,role,status) VALUES(${String(x.username).trim()},${h},${String(x.displayName).trim()},'admin','approved') RETURNING id`;
   return json({ok:true,message:"관리자 계정이 생성됐습니다. 로그인해 주세요."});
  }
  if(method==="POST" && p[0]==="register") {
   const x=await body(req); if(!x.username||!x.displayName||String(x.password||"").length<8) return fail("모든 항목을 입력하고 비밀번호는 8자 이상 설정해 주세요.");
   const h=await passwordHash(x.password);
   try { await db().sql`INSERT INTO users(username,password_hash,display_name) VALUES(${String(x.username).trim()},${h},${String(x.displayName).trim()})`; }
   catch { return fail("이미 사용 중인 아이디입니다.",409); }
   return json({ok:true,message:"가입 신청이 완료됐습니다. 관리자 승인을 기다려 주세요."});
  }
  if(method==="POST" && p[0]==="login") {
   const x=await body(req); const rows=await db().sql`SELECT * FROM users WHERE username=${String(x.username||"").trim()}`; const u=rows[0];
   if(!u || !(await passwordOk(x.password||"",u.password_hash))) return fail("아이디 또는 비밀번호를 확인해 주세요.",401);
   if(u.status!=="approved") return fail("아직 관리자 승인이 완료되지 않았습니다.",403);
   const token=randomBytes(32).toString("hex"); await db().sql`INSERT INTO sessions(token_hash,user_id,expires_at) VALUES(${hashToken(token)},${u.id},NOW()+INTERVAL '14 days')`;
   return json({ok:true,user:{id:u.id,display_name:u.display_name,role:u.role}},200,{"set-cookie":cookie(token)});
  }
  if(method==="POST" && p[0]==="logout") { const t=getCookie(req); if(t) await db().sql`DELETE FROM sessions WHERE token_hash=${hashToken(t)}`; return json({ok:true},200,{"set-cookie":clearCookie}); }
  const user=await me(req); if(!user) return fail("로그인이 필요합니다.",401);
  const admin=user.role==="admin";
  if(method==="GET" && p[0]==="players") { const rows=await db().sql`SELECT * FROM players ORDER BY nickname`; return json({players:rows}); }
  if(method==="POST" && p[0]==="players") {
   if(!admin) return fail("관리자만 유저를 등록할 수 있습니다.",403); const x=await body(req); if(!String(x.nickname||"").trim()) return fail("닉네임을 입력해 주세요.");
   try { const rows=await db().sql`INSERT INTO players(nickname,tier,score,main_lane,sub_lane1,sub_lane2,note) VALUES(${x.nickname.trim()},${x.tier||'미배치'},${Number(x.score)||1000},${x.main_lane||'미정'},${x.sub_lane1||'미정'},${x.sub_lane2||'미정'},${x.note||''}) RETURNING *`; return json({player:rows[0]}); } catch { return fail("이미 등록된 닉네임이거나 입력값을 확인해 주세요.",409); }
  }
  if(method==="DELETE" && p[0]==="players" && p[1]) { if(!admin) return fail("관리자 권한이 필요합니다.",403); try { await db().sql`DELETE FROM players WHERE id=${Number(p[1])}`; return json({ok:true}); } catch { return fail("경기 기록에 포함된 유저는 삭제할 수 없습니다.",409); } }
  if(method==="GET" && p[0]==="matches" && p.length===1) { const rows=await db().sql`SELECT m.*,u.display_name AS author,(SELECT COUNT(*)::int FROM match_players mp WHERE mp.match_id=m.id) AS participants FROM matches m LEFT JOIN users u ON u.id=m.created_by ORDER BY m.played_at DESC,m.id DESC`; return json({matches:rows}); }
  if(method==="POST" && p[0]==="matches") {
   if(!admin) return fail("관리자만 경기를 등록할 수 있습니다.",403); const x=await body(req); const blue=x.blue||[], red=x.red||[];
   if(blue.length!==5||red.length!==5||new Set([...blue,...red].map(String)).size!==10) return fail("블루팀과 레드팀에 서로 다른 유저 5명씩 선택해 주세요.");
   if(!["blue","red"].includes(x.winner)) return fail("승리 팀을 선택해 주세요.");
   const all=[...blue.map(v=>Number(v)),...red.map(v=>Number(v))]; const found=await db().sql`SELECT id FROM players WHERE id = ANY(${all}::bigint[])`; if(found.length!==10) return fail("등록된 유저 10명을 선택해 주세요.");
   const m=await db().sql`INSERT INTO matches(played_at,winner,memo,created_by) VALUES(${x.played_at||new Date().toISOString().slice(0,10)},${x.winner},${x.memo||''},${user.id}) RETURNING id`;
   const mid=m[0].id;
   for(const [team,ids] of [["blue",blue],["red",red]]) for(const id of ids) { const lane=x.lanes?.[id]||"미정", champion=x.champions?.[id]||""; await db().sql`INSERT INTO match_players(match_id,player_id,team,lane,champion) VALUES(${mid},${Number(id)},${team},${lane},${champion})`; }
   return json({ok:true,id:mid});
  }
  if(method==="GET" && p[0]==="matches" && p[1]) { const rows=await db().sql`SELECT m.*,u.display_name AS author FROM matches m LEFT JOIN users u ON u.id=m.created_by WHERE m.id=${Number(p[1])}`; if(!rows[0]) return fail("경기를 찾을 수 없습니다.",404); const people=await db().sql`SELECT mp.*,p.nickname,p.tier,p.score FROM match_players mp JOIN players p ON p.id=mp.player_id WHERE mp.match_id=${Number(p[1])} ORDER BY mp.team,p.nickname`; return json({match:rows[0],players:people}); }
  if(method==="GET" && p[0]==="records") { const rows=await db().sql`SELECT p.id,p.nickname,p.tier,p.score,COUNT(mp.id)::int AS games,COUNT(mp.id) FILTER (WHERE m.winner=mp.team)::int AS wins,COUNT(mp.id) FILTER (WHERE m.winner<>mp.team)::int AS losses,CASE WHEN COUNT(mp.id)=0 THEN 0 ELSE ROUND(100.0*COUNT(mp.id) FILTER (WHERE m.winner=mp.team)/COUNT(mp.id),1) END AS win_rate FROM players p LEFT JOIN match_players mp ON mp.player_id=p.id LEFT JOIN matches m ON m.id=mp.match_id GROUP BY p.id ORDER BY wins DESC,games DESC,p.nickname`; return json({records:rows}); }
  if(method==="GET" && p[0]==="admin" && p[1]==="users") { if(!admin) return fail("관리자 권한이 필요합니다.",403); const rows=await db().sql`SELECT id,username,display_name,role,status,created_at FROM users ORDER BY created_at DESC`; return json({users:rows}); }
  if(method==="PATCH" && p[0]==="admin" && p[1]==="users" && p[2]) { if(!admin) return fail("관리자 권한이 필요합니다.",403); const x=await body(req); if(!["approved","rejected","admin","member"].includes(x.value)) return fail("잘못된 상태입니다."); const field=["approved","rejected"].includes(x.value)?"status":"role"; const rows=field==="status"?await db().sql`UPDATE users SET status=${x.value} WHERE id=${Number(p[2])} RETURNING id`:await db().sql`UPDATE users SET role=${x.value} WHERE id=${Number(p[2])} RETURNING id`; return json({ok:!!rows.length}); }
  return fail("요청한 경로를 찾을 수 없습니다.",404);
 } catch(e) { console.error(e); return fail("서버 처리 중 오류가 발생했습니다. Netlify Database 연결과 함수 로그를 확인해 주세요.",500); }
};
export const config = { path: "/api/*" };
