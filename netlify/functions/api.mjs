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
let initialized;
async function migrate() {
 const d=db();
 await d.sql`CREATE TABLE IF NOT EXISTS users (id BIGSERIAL PRIMARY KEY, username TEXT NOT NULL UNIQUE, password_hash TEXT NOT NULL, display_name TEXT NOT NULL, role TEXT NOT NULL DEFAULT 'member', status TEXT NOT NULL DEFAULT 'pending', created_at TIMESTAMPTZ NOT NULL DEFAULT NOW())`;
 await d.sql`CREATE TABLE IF NOT EXISTS sessions (token_hash TEXT PRIMARY KEY, user_id BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE, expires_at TIMESTAMPTZ NOT NULL)`;
 await d.sql`CREATE TABLE IF NOT EXISTS players (id BIGSERIAL PRIMARY KEY, nickname TEXT NOT NULL UNIQUE, tier TEXT NOT NULL DEFAULT '미배치', score INTEGER NOT NULL DEFAULT 1000, main_lane TEXT NOT NULL DEFAULT '미정', sub_lane1 TEXT NOT NULL DEFAULT '미정', sub_lane2 TEXT NOT NULL DEFAULT '미정', note TEXT DEFAULT '')`;
 await d.sql`CREATE TABLE IF NOT EXISTS matches (id BIGSERIAL PRIMARY KEY, played_at DATE NOT NULL, winner TEXT NOT NULL CHECK(winner IN ('blue','red')), memo TEXT DEFAULT '', created_by BIGINT REFERENCES users(id), created_at TIMESTAMPTZ NOT NULL DEFAULT NOW())`;
 await d.sql`CREATE TABLE IF NOT EXISTS match_players (id BIGSERIAL PRIMARY KEY, match_id BIGINT NOT NULL REFERENCES matches(id) ON DELETE CASCADE, player_id BIGINT NOT NULL REFERENCES players(id), team TEXT NOT NULL CHECK(team IN ('blue','red')), lane TEXT NOT NULL, champion TEXT DEFAULT '', UNIQUE(match_id,player_id))`;
 await d.sql`ALTER TABLE matches ADD COLUMN IF NOT EXISTS riot_id TEXT, ADD COLUMN IF NOT EXISTS title TEXT DEFAULT '', ADD COLUMN IF NOT EXISTS duration INTEGER, ADD COLUMN IF NOT EXISTS game_version TEXT, ADD COLUMN IF NOT EXISTS played_time TIMESTAMPTZ`;
 await d.sql`ALTER TABLE match_players ADD COLUMN IF NOT EXISTS stats JSONB, ADD COLUMN IF NOT EXISTS tier_snapshot TEXT`;
 await d.sql`CREATE UNIQUE INDEX IF NOT EXISTS matches_riot_id_unique ON matches(riot_id) WHERE riot_id IS NOT NULL`;
 await d.sql`CREATE INDEX IF NOT EXISTS match_players_player_idx ON match_players(player_id)`;

}
function init(){ return initialized ??= migrate().catch(e=>{initialized=null;throw e}) }
async function me(req) { const t=getCookie(req); if(!t) return null; const rows=await db().sql`SELECT u.id,u.username,u.display_name,u.role,u.status FROM sessions s JOIN users u ON u.id=s.user_id WHERE s.token_hash=${hashToken(t)} AND s.expires_at>NOW() AND u.status='approved'`; return rows[0]||null; }
const body = async req => { try { return await req.json(); } catch { return {}; } };
const fail=(message,status=400)=>json({error:message},status);
const POSITIONS=["탑","정글","미드","원딜","서폿"];
const TABLE={I:[8,6,4,2],B:[15,13,11,10],S:[23,21,19,17],G:[31,29,27,25],P:[39,37,35,33],E:[50,47,44,41],D:[65,61,57,53]};
function tierScore(t){if(t==="미배치")return 0;const m=/^([IBSGPED])([1-4])$/.exec(t);if(m)return TABLE[m[1]][Number(m[2])-1];const master=/^M (\d{1,5})LP$/.exec(t);return master?75+2*Math.floor(Number(master[1])/100):null}
function matchId(v){const s=String(v||"").trim().toUpperCase();return /^(KR_)?[0-9]{5,18}$/.test(s)?(s.startsWith("KR_")?s:"KR_"+s):null}
function problem(message,status){throw Object.assign(new Error(message),{publicStatus:status})}
async function fetchMatch(id){
 const key=process.env.RIOT_API_KEY;
 if(!key)problem("Netlify에 RIOT_API_KEY를 설정해 주세요.",503);
 let res;try{res=await fetch("https://asia.api.riotgames.com/lol/match/v5/matches/"+encodeURIComponent(id),{headers:{"X-Riot-Token":key},signal:AbortSignal.timeout(12000)})}catch{problem("라이엇 서버 연결이 지연되고 있습니다. 잠시 후 다시 시도해 주세요.",502)}
 if(!res.ok)problem(({401:"Riot API 키가 유효하지 않습니다.",403:"Riot API 키 또는 경기 접근 권한을 확인해 주세요.",404:"조회 가능한 경기를 찾지 못했습니다. 게임 ID를 확인하거나 수동 등록해 주세요.",429:"Riot API 요청 한도에 도달했습니다. 잠시 기다려 주세요."})[res.status]||"라이엇 서버에서 경기 정보를 가져오지 못했습니다.",res.status===429?429:422);
 const raw=await res.json(), info=raw.info, pp=info?.participants;
 if(!Array.isArray(pp)||pp.length!==10||pp.filter(p=>p.teamId===100).length!==5||pp.filter(p=>p.teamId===200).length!==5||info.mapId!==11)problem("소환사의 협곡 5대5 경기만 등록할 수 있습니다.",422);
 if(info.gameType!=="CUSTOM_GAME" && info.queueId!==0)problem("사용자 설정 내전 경기만 등록할 수 있습니다.",422);
 const winning=info.teams?.find(t=>t.win)?.teamId;
 if(![100,200].includes(winning))problem("승리팀 정보가 없는 경기입니다.",422);
 const ts=Number(info.gameStartTimestamp||info.gameCreation);if(!Number.isFinite(ts)||ts<=0)problem("경기 시간 정보가 없습니다.",422);
 const played_time=new Date(ts).toISOString(), played_at=new Date(ts+9*3600000).toISOString().slice(0,10);
 const roles={TOP:"탑",JUNGLE:"정글",MIDDLE:"미드",BOTTOM:"원딜",UTILITY:"서폿"};
 const num=x=>Number.isFinite(Number(x))&&x!=null?Number(x):null;
 const duration=Number(info.gameDuration);
 return {gameId:id,winner:winning===100?"blue":"red",played_at,played_time,duration:duration>100000?Math.round(duration/1000):duration||null,game_version:String(info.gameVersion||""),
 participants:pp.map((p,index)=>({index,team:p.teamId===100?"blue":"red",lane:roles[p.teamPosition]||roles[p.individualPosition]||"미정",champion:String(p.championName||""),championId:num(p.championId),kills:num(p.kills),deaths:num(p.deaths),assists:num(p.assists),damage:num(p.totalDamageDealtToChampions),cs:p.totalMinionsKilled==null?null:Number(p.totalMinionsKilled)+Number(p.neutralMinionsKilled||0),gold:num(p.goldEarned),items:Array.from({length:7},(_,i)=>num(p["item"+i])||0),spells:[num(p.summoner1Id),num(p.summoner2Id)],runes:p.perks?.styles?.map(s=>({style:s.style,selections:s.selections?.map(r=>r.perk)||[]}))||[]}))};
}
export default async (req) => {
 try {
  await init();
  const url=new URL(req.url); const p=url.pathname.replace(/^\/api\/?/,"").split("/").filter(Boolean); const method=req.method;
  if (!["GET","HEAD","OPTIONS"].includes(method)) {
    const origin=req.headers.get("origin");
    if(origin && origin!==url.origin) return fail("잘못된 요청 출처입니다.",403);
    if(!req.headers.get("content-type")?.includes("application/json") && p[0]!=="logout") return fail("JSON 요청만 허용합니다.",415);
  }
  if(method==="GET" && p[0]==="status") {
   const count=await db().sql`SELECT COUNT(*)::int AS n FROM users`;
   const user=await me(req);
   const stats=user?await db().sql`SELECT (SELECT COUNT(*)::int FROM players) AS players,(SELECT COUNT(*)::int FROM matches) AS matches,(SELECT COUNT(*)::int FROM users WHERE status='pending') AS pending`:[];
   return json({needsSetup:Number(count[0].n)===0,user,stats:stats[0]||null});
  }
  if(method==="POST" && p[0]==="setup") {
   const x=await body(req); if(!String(x.username||"").trim()||!String(x.displayName||"").trim()||String(x.password||"").length<8||String(x.password||"").length>256) return fail("아이디, 표시 이름과 8자 이상의 비밀번호를 입력해 주세요.");
   const count=await db().sql`SELECT COUNT(*)::int AS n FROM users`; if(Number(count[0].n)!==0) return fail("최초 관리자 계정은 이미 생성됐습니다.",409);
   const h=await passwordHash(x.password); const rows=await db().sql`INSERT INTO users(username,password_hash,display_name,role,status) VALUES(${String(x.username).trim()},${h},${String(x.displayName).trim()},'admin','approved') RETURNING id`;
   return json({ok:true,message:"관리자 계정이 생성됐습니다. 로그인해 주세요."});
  }
  if(method==="POST" && p[0]==="register") {
   const x=await body(req); if(!String(x.username||"").trim()||!String(x.displayName||"").trim()||String(x.password||"").length<8||String(x.password||"").length>256) return fail("모든 항목을 입력하고 비밀번호는 8자 이상 설정해 주세요.");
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
  if(["POST","PATCH"].includes(method) && p[0]==="players") {
   if(!admin) return fail("관리자 권한이 필요합니다.",403);
   const x=await body(req), nickname=String(x.nickname||"").trim(), tier=String(x.tier||"");
   if(!nickname || nickname.length>60) return fail("닉네임을 1~60자로 입력해 주세요.");
   const score=tierScore(tier); if(score===null) return fail("티어와 단계를 확인해 주세요.");
   const lanes=[x.main_lane,x.sub_lane1,x.sub_lane2].map(v=>POSITIONS.includes(v)?v:"미정");
   const actual=lanes.filter(v=>v!=="미정");if(new Set(actual).size!==actual.length)return fail("라인을 중복 선택할 수 없습니다.");
   try {
    const note=String(x.note||"").slice(0,500);
    const rows=method==="PATCH"?await db().sql`UPDATE players SET nickname=${nickname},tier=${tier},score=${score},main_lane=${lanes[0]},sub_lane1=${lanes[1]},sub_lane2=${lanes[2]},note=${note} WHERE id=${p[1]} RETURNING *`:await db().sql`INSERT INTO players(nickname,tier,score,main_lane,sub_lane1,sub_lane2,note) VALUES(${nickname},${tier},${score},${lanes[0]},${lanes[1]},${lanes[2]},${note}) RETURNING *`;
    return rows.length?json({player:rows[0]}):fail("유저를 찾을 수 없습니다.",404);
   } catch(e) { if(e.code==="23505")return fail("이미 등록된 닉네임입니다.",409);throw e }
  }
  if(method==="DELETE" && p[0]==="players" && p[1]) { if(!admin) return fail("관리자 권한이 필요합니다.",403); try { await db().sql`DELETE FROM players WHERE id=${Number(p[1])}`; return json({ok:true}); } catch { return fail("경기 기록에 포함된 유저는 삭제할 수 없습니다.",409); } }
  if(method==="GET" && p[0]==="matches" && p.length===1) {
    const offset=Math.max(0,Math.min(100000,Number(url.searchParams.get("offset"))||0));
    const rows=await db().sql`SELECT m.*,u.display_name AS author,COALESCE((SELECT jsonb_agg(jsonb_build_object('id',mp.id,'player_id',mp.player_id,'nickname',pl.nickname,'tier',COALESCE(mp.tier_snapshot,pl.tier),'team',mp.team,'lane',mp.lane,'champion',mp.champion,'championId',mp.stats->>'championId') ORDER BY mp.id) FROM match_players mp JOIN players pl ON pl.id=mp.player_id WHERE mp.match_id=m.id),'[]'::jsonb) AS players FROM matches m LEFT JOIN users u ON u.id=m.created_by ORDER BY m.played_at DESC,COALESCE(m.played_time,m.created_at) DESC,m.id DESC LIMIT 10 OFFSET ${offset}`;
    const count=await db().sql`SELECT COUNT(*)::int AS n FROM matches`;
    return json({matches:rows,total:count[0].n});
  }
  if(method==="POST" && p[0]==="riot" && p[1]==="preview") {
    if(!admin)return fail("관리자 권한이 필요합니다.",403);
    const x=await body(req), id=matchId(x.gameId);
    if(!id)return fail("한국 서버 게임 ID를 숫자로 입력해 주세요.");
    const existing=await db().sql`SELECT id FROM matches WHERE riot_id=${id}`;
    if(existing.length)return fail("이미 등록된 경기입니다.",409);
    return json(await fetchMatch(id));
  }
  if(["POST","PATCH"].includes(method) && p[0]==="matches") {
    if(!admin)return fail("관리자만 경기 기록을 관리할 수 있습니다.",403);
    const x=await body(req), editing=method==="PATCH", previous=editing?(await db().sql`SELECT * FROM matches WHERE id=${p[1]}`)[0]:null;
    if(editing&&!previous)return fail("경기를 찾을 수 없습니다.",404);
    let riot=null, riotId=null;
    if(editing&&previous.riot_id) {
      riotId=previous.riot_id;
      const old=await db().sql`SELECT * FROM match_players WHERE match_id=${previous.id} ORDER BY id`;
      riot={winner:previous.winner,played_at:new Date(previous.played_at).toISOString().slice(0,10),played_time:previous.played_time,duration:previous.duration,game_version:previous.game_version,participants:old.map((a,i)=>({...a.stats,index:i,team:a.team,lane:a.lane,champion:a.champion}))};
    } else if(x.gameId) {
      if(x.consent!==true)return fail("참가자들의 기록 공유 동의를 확인해 주세요.");
      riotId=matchId(x.gameId);if(!riotId)return fail("게임 ID가 올바르지 않습니다.");
      const exists=await db().sql`SELECT id FROM matches WHERE riot_id=${riotId}`;if(exists.length)return fail("이미 등록된 경기입니다.",409);
      riot=await fetchMatch(riotId);
    }
    const items=x.participants;
    if(!Array.isArray(items)||items.length!==10)return fail("참가자 10명을 선택해 주세요.");
    const ids=items.map(a=>String(a.player_id||""));
    if(ids.some(v=>!/^\d+$/.test(v))||new Set(ids).size!==10)return fail("서로 다른 등록 유저 10명을 선택해 주세요.");
    const found=await db().sql`SELECT id,tier FROM players WHERE id=ANY(${ids}::bigint[])`;
    if(found.length!==10)return fail("등록된 참가자를 선택해 주세요.");
    const people=items.map((a,i)=>{
      const r=riot?.participants[i], team=r?.team||a.team;
      return {player_id:ids[i],team,lane:POSITIONS.includes(a.lane)?a.lane:"미정",champion:r?.champion||String(a.champion||"").trim().slice(0,60),stats:r?Object.fromEntries(Object.entries(r).filter(([k])=>!["index","team","lane","champion"].includes(k))):null,tier_snapshot:found.find(p=>String(p.id)===ids[i]).tier};
    });
    if(people.filter(a=>a.team==="blue").length!==5||people.filter(a=>a.team==="red").length!==5)return fail("각 팀에 5명이 필요합니다.");
    const winner=riot?.winner||x.winner, date=riot?.played_at||String(x.played_at||"");
    if(!["blue","red"].includes(winner)||!/^\d{4}-\d{2}-\d{2}$/.test(date))return fail("경기 날짜와 승리팀을 확인해 주세요.");
    const title=String(x.title||"").slice(0,100), memo=String(x.memo||"").slice(0,1000), payload=JSON.stringify(people);
    let result;
    if(editing) {
     // One statement: delete previous rows and insert new rows using a dependency CTE.
     result=await db().sql`WITH updated AS (UPDATE matches SET played_at=${date},winner=${winner},title=${title},memo=${memo} WHERE id=${previous.id} RETURNING id), gone AS (DELETE FROM match_players WHERE match_id=(SELECT id FROM updated) RETURNING id), inserted AS (INSERT INTO match_players(match_id,player_id,team,lane,champion,stats,tier_snapshot) SELECT updated.id,p.player_id,p.team,p.lane,p.champion,p.stats,p.tier_snapshot FROM updated CROSS JOIN jsonb_to_recordset(${payload}::jsonb) AS p(player_id bigint,team text,lane text,champion text,stats jsonb,tier_snapshot text) CROSS JOIN (SELECT count(*) FROM gone) g RETURNING match_id) SELECT id FROM updated`;
    }else{
     result=await db().sql`WITH created AS (INSERT INTO matches(played_at,winner,memo,created_by,riot_id,title,duration,game_version,played_time) VALUES(${date},${winner},${memo},${user.id},${riotId},${title},${riot?.duration??null},${riot?.game_version??null},${riot?.played_time??null}) RETURNING id), inserted AS (INSERT INTO match_players(match_id,player_id,team,lane,champion,stats,tier_snapshot) SELECT created.id,p.player_id,p.team,p.lane,p.champion,p.stats,p.tier_snapshot FROM created CROSS JOIN jsonb_to_recordset(${payload}::jsonb) AS p(player_id bigint,team text,lane text,champion text,stats jsonb,tier_snapshot text) RETURNING match_id) SELECT id FROM created`;
    }
    return json({ok:true,id:result[0].id});
  }
  if(method==="GET" && p[0]==="matches" && p[1]) {
    const rows=await db().sql`SELECT * FROM matches WHERE id=${p[1]}`;
    if(!rows[0])return fail("경기를 찾을 수 없습니다.",404);
    const people=await db().sql`SELECT mp.*,pl.nickname,COALESCE(mp.tier_snapshot,pl.tier) AS tier FROM match_players mp JOIN players pl ON pl.id=mp.player_id WHERE mp.match_id=${p[1]} ORDER BY mp.id`;
    return json({match:rows[0],players:people});
  }
  if(method==="DELETE" && p[0]==="matches" && p[1]){
    if(!admin)return fail("관리자 권한이 필요합니다.",403);
    await db().sql`DELETE FROM matches WHERE id=${p[1]}`;return json({ok:true});
  }
  if(method==="GET" && p[0]==="records" && p[1]) {
    const rows=await db().sql`SELECT * FROM players WHERE id=${p[1]}`;
    if(!rows.length)return fail("유저를 찾을 수 없습니다.",404);
    const games=await db().sql`SELECT mp.*,m.winner,m.played_at,m.played_time,m.duration,m.game_version,m.title FROM match_players mp JOIN matches m ON m.id=mp.match_id WHERE mp.player_id=${p[1]} ORDER BY m.played_at DESC,COALESCE(m.played_time,m.created_at) DESC,m.id DESC`;
    return json({player:rows[0],games});
  }
  if(method==="GET" && p[0]==="admin" && p[1]==="users") { if(!admin) return fail("관리자 권한이 필요합니다.",403); const rows=await db().sql`SELECT id,username,display_name,role,status,created_at FROM users ORDER BY created_at DESC`; return json({users:rows}); }
  if(method==="PATCH" && p[0]==="admin" && p[1]==="users" && p[2]) { if(!admin) return fail("관리자 권한이 필요합니다.",403); const x=await body(req); if(!["approved","rejected","admin","member"].includes(x.value)) return fail("잘못된 상태입니다."); const field=["approved","rejected"].includes(x.value)?"status":"role"; const rows=field==="status"?await db().sql`UPDATE users SET status=${x.value} WHERE id=${Number(p[2])} RETURNING id`:await db().sql`UPDATE users SET role=${x.value} WHERE id=${Number(p[2])} RETURNING id`; return json({ok:!!rows.length}); }
  return fail("요청한 경로를 찾을 수 없습니다.",404);
 } catch(e) { if(e.publicStatus)return fail(e.message,e.publicStatus); if(e.code==="23505")return fail("이미 등록된 정보입니다.",409); console.error(e); return fail("서버 처리 중 오류가 발생했습니다. Netlify Database 연결과 함수 로그를 확인해 주세요.",500); }
};
export const config = { path: "/api/*" };
