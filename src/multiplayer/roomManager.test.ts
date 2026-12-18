import test from 'node:test';
import assert from 'node:assert/strict';
import type { WebSocket } from 'ws';
import { MultiplayerRoomManager } from '../../server/roomManager.ts';
import { PLAYER_MAX_HP } from '../game/constants.ts';
import type { ServerToClientMessage } from './types.ts';

class MockSocket {
  static readonly OPEN = 1;
  readonly OPEN = 1;
  readyState = 1;
  readonly sent: ServerToClientMessage[] = [];

  send(data: string): void {
    this.sent.push(JSON.parse(data) as ServerToClientMessage);
  }

  popAll(): ServerToClientMessage[] {
    return this.sent.splice(0, this.sent.length);
  }
}

function asWs(mock: MockSocket): WebSocket {
  return mock as unknown as WebSocket;
}

test('creates room with code, joins by room code + name, and rejects invalid code', () => {
  const manager = new MultiplayerRoomManager();
  const hostWs = new MockSocket();
  const guestWs = new MockSocket();
  const badWs = new MockSocket();

  manager.registerConnection(asWs(hostWs));
  manager.registerConnection(asWs(guestWs));
  manager.registerConnection(asWs(badWs));

  manager.handleMessage(
    asWs(hostWs),
    JSON.stringify({
      type: 'room:create',
      playerName: 'Minh Kiếm',
      gender: 'male',
      worldId: 'spring',
    })
  );

  const hostMsgs = hostWs.popAll();
  const created = hostMsgs.find((m) => m.type === 'room:joined');
  assert.ok(created && created.type === 'room:joined');
  assert.equal(created.players.length, 1);
  assert.equal(created.players[0].name, 'Minh Kiếm');
  assert.ok(created.roomCode.length >= 4);
  assert.ok(created.monsters.length > 0);

  // Invalid room code returns error
  manager.handleMessage(
    asWs(badWs),
    JSON.stringify({
      type: 'room:join',
      roomCode: 'ZZZZ99',
      playerName: 'Khách',
      gender: 'female',
    })
  );
  const badMsgs = badWs.popAll();
  assert.equal(badMsgs[0]?.type, 'room:error');

  // Guest joins with valid room code
  manager.handleMessage(
    asWs(guestWs),
    JSON.stringify({
      type: 'room:join',
      roomCode: created.roomCode,
      playerName: 'Lan Pháp Sư',
      gender: 'female',
    })
  );

  const guestMsgs = guestWs.popAll();
  const guestJoined = guestMsgs.find((m) => m.type === 'room:joined');
  assert.ok(guestJoined && guestJoined.type === 'room:joined');
  assert.equal(guestJoined.roomCode, created.roomCode);
  assert.equal(guestJoined.players.length, 2);

  const hostUpdates = hostWs.popAll();
  const stateMsg = hostUpdates.find((m) => m.type === 'room:state');
  assert.ok(stateMsg && stateMsg.type === 'room:state');
  assert.equal(stateMsg.players.length, 2);
});

test('non-allied players can damage each other, allies deal zero damage, breaking alliance restores PvP', () => {
  const manager = new MultiplayerRoomManager();
  const p1Ws = new MockSocket();
  const p2Ws = new MockSocket();

  manager.registerConnection(asWs(p1Ws));
  manager.registerConnection(asWs(p2Ws));

  manager.handleMessage(
    asWs(p1Ws),
    JSON.stringify({
      type: 'room:create',
      playerName: 'Người Chơi 1',
      gender: 'male',
      worldId: 'spring',
    })
  );
  const p1Joined = p1Ws.popAll().find((m) => m.type === 'room:joined');
  assert.ok(p1Joined && p1Joined.type === 'room:joined');

  manager.handleMessage(
    asWs(p2Ws),
    JSON.stringify({
      type: 'room:join',
      roomCode: p1Joined.roomCode,
      playerName: 'Người Chơi 2',
      gender: 'female',
    })
  );
  const p2Joined = p2Ws.popAll().find((m) => m.type === 'room:joined');
  assert.ok(p2Joined && p2Joined.type === 'room:joined');
  p1Ws.popAll();

  const p1Id = p1Joined.playerId;
  const p2Id = p2Joined.playerId;

  // 1. Not allied -> PvP hit deals damage
  manager.handleMessage(
    asWs(p1Ws),
    JSON.stringify({
      type: 'combat:hit_player',
      worldId: 'spring',
      targetId: p2Id,
      damage: 25,
      pushX: 1,
      pushY: 0,
      knockback: 120,
    })
  );

  const p2AfterHit = p2Ws.popAll().find((m) => m.type === 'player:damaged');
  assert.ok(p2AfterHit && p2AfterHit.type === 'player:damaged');
  assert.equal(p2AfterHit.targetId, p2Id);
  assert.equal(p2AfterHit.damage, 25);
  assert.equal(p2AfterHit.hp, PLAYER_MAX_HP - 25);
  assert.equal(p2AfterHit.isPvp, true);
  p1Ws.popAll();

  // Wait out PvP invuln window via tick
  manager.tick(0.6);
  p1Ws.popAll();
  p2Ws.popAll();

  // 2. Form alliance -> PvP hit is blocked completely
  manager.handleMessage(
    asWs(p1Ws),
    JSON.stringify({ type: 'alliance:request', targetId: p2Id })
  );
  manager.handleMessage(
    asWs(p2Ws),
    JSON.stringify({ type: 'alliance:respond', fromId: p1Id, accept: true })
  );
  p1Ws.popAll();
  p2Ws.popAll();

  manager.handleMessage(
    asWs(p1Ws),
    JSON.stringify({
      type: 'combat:hit_player',
      worldId: 'spring',
      targetId: p2Id,
      damage: 30,
      pushX: 1,
      pushY: 0,
      knockback: 120,
    })
  );
  const p2AllyHitMsgs = p2Ws.popAll();
  assert.equal(
    p2AllyHitMsgs.some((m) => m.type === 'player:damaged'),
    false,
    'Allied players must not take PvP damage from each other'
  );

  // 3. Break alliance -> PvP damage resumes
  manager.handleMessage(
    asWs(p1Ws),
    JSON.stringify({ type: 'alliance:break', targetId: p2Id })
  );
  p1Ws.popAll();
  p2Ws.popAll();

  manager.handleMessage(
    asWs(p1Ws),
    JSON.stringify({
      type: 'combat:hit_player',
      worldId: 'spring',
      targetId: p2Id,
      damage: 20,
      pushX: 1,
      pushY: 0,
      knockback: 120,
    })
  );
  const p2AfterBreak = p2Ws.popAll().find((m) => m.type === 'player:damaged');
  assert.ok(p2AfterBreak && p2AfterBreak.type === 'player:damaged');
  assert.equal(p2AfterBreak.hp, PLAYER_MAX_HP - 45);
});

test('two players can fight the same monster simultaneously and share kill rewards', () => {
  const manager = new MultiplayerRoomManager();
  const p1Ws = new MockSocket();
  const p2Ws = new MockSocket();

  manager.registerConnection(asWs(p1Ws));
  manager.registerConnection(asWs(p2Ws));

  manager.handleMessage(
    asWs(p1Ws),
    JSON.stringify({
      type: 'room:create',
      playerName: 'Chiến Binh',
      gender: 'male',
      worldId: 'spring',
    })
  );
  const p1Joined = p1Ws.popAll().find((m) => m.type === 'room:joined');
  assert.ok(p1Joined && p1Joined.type === 'room:joined');

  manager.handleMessage(
    asWs(p2Ws),
    JSON.stringify({
      type: 'room:join',
      roomCode: p1Joined.roomCode,
      playerName: 'Xạ Thủ',
      gender: 'female',
    })
  );
  const p2Joined = p2Ws.popAll().find((m) => m.type === 'room:joined');
  assert.ok(p2Joined && p2Joined.type === 'room:joined');

  // Form alliance so both get full shared reward
  manager.handleMessage(
    asWs(p1Ws),
    JSON.stringify({ type: 'alliance:request', targetId: p2Joined.playerId })
  );
  manager.handleMessage(
    asWs(p2Ws),
    JSON.stringify({
      type: 'alliance:respond',
      fromId: p1Joined.playerId,
      accept: true,
    })
  );
  p1Ws.popAll();
  p2Ws.popAll();

  const targetMonster = p1Joined.monsters.find((m) => !m.dead && m.hp > 10);
  assert.ok(targetMonster, 'Expected an alive monster in room');

  // Player 1 deals partial damage
  const firstHit = Math.max(1, Math.floor(targetMonster.hp / 2));
  manager.handleMessage(
    asWs(p1Ws),
    JSON.stringify({
      type: 'combat:hit_monster',
      worldId: 'spring',
      monsterId: targetMonster.id,
      damage: firstHit,
      pushX: 1,
      pushY: 0,
      knockback: 80,
    })
  );

  const p2SawDamage = p2Ws
    .popAll()
    .find((m) => m.type === 'monster:damaged');
  assert.ok(p2SawDamage && p2SawDamage.type === 'monster:damaged');
  assert.equal(p2SawDamage.monsterId, targetMonster.id);
  assert.equal(p2SawDamage.hp, targetMonster.hp - firstHit);
  p1Ws.popAll();

  // Player 2 finishes off the same monster
  const finishingBlow = targetMonster.hp;
  manager.handleMessage(
    asWs(p2Ws),
    JSON.stringify({
      type: 'combat:hit_monster',
      worldId: 'spring',
      monsterId: targetMonster.id,
      damage: finishingBlow,
      pushX: 0,
      pushY: 1,
      knockback: 80,
    })
  );

  const p1KillMsg = p1Ws.popAll().find((m) => m.type === 'monster:killed');
  const p2KillMsg = p2Ws.popAll().find((m) => m.type === 'monster:killed');
  assert.ok(p1KillMsg && p1KillMsg.type === 'monster:killed');
  assert.ok(p2KillMsg && p2KillMsg.type === 'monster:killed');
  assert.equal(p1KillMsg.monsterId, targetMonster.id);
  assert.ok(
    (p1KillMsg.rewards[p1Joined.playerId] ?? 0) > 0,
    'Contributor 1 must receive Power Points'
  );
  assert.ok(
    (p1KillMsg.rewards[p2Joined.playerId] ?? 0) > 0,
    'Contributor 2 must receive Power Points'
  );
});

test('two teammates enter Quest World together, clear quest waves, and both receive shared completion rewards', () => {
  const manager = new MultiplayerRoomManager();
  const p1Ws = new MockSocket();
  const p2Ws = new MockSocket();

  manager.registerConnection(asWs(p1Ws));
  manager.registerConnection(asWs(p2Ws));

  manager.handleMessage(
    asWs(p1Ws),
    JSON.stringify({
      type: 'room:create',
      playerName: 'Đội Trưởng',
      gender: 'male',
      worldId: 'spring',
    })
  );
  const p1Joined = p1Ws.popAll().find((m) => m.type === 'room:joined');
  assert.ok(p1Joined && p1Joined.type === 'room:joined');

  manager.handleMessage(
    asWs(p2Ws),
    JSON.stringify({
      type: 'room:join',
      roomCode: p1Joined.roomCode,
      playerName: 'Đồng Đội',
      gender: 'female',
    })
  );
  const p2Joined = p2Ws.popAll().find((m) => m.type === 'room:joined');
  assert.ok(p2Joined && p2Joined.type === 'room:joined');
  p1Ws.popAll();

  // Player 1 enters Quest World via Quest Gate sync
  manager.handleMessage(
    asWs(p1Ws),
    JSON.stringify({
      type: 'player:sync',
      worldId: 'quest',
      x: 16,
      y: 80,
      facing: 'down',
      isMoving: false,
      walkPhase: 0,
      gender: 'male',
      level: 1,
      maxHp: PLAYER_MAX_HP,
      shieldHp: 0,
      powerPoints: 0,
      kills: 0,
      evolutionLabel: 'Tân Binh',
      attackDamage: 100,
      defensePct: 0,
    })
  );

  // Player 2 clicks Join Teammates in Quest
  manager.handleMessage(
    asWs(p2Ws),
    JSON.stringify({
      type: 'quest:join_teammates',
    })
  );

  const p2QuestSnap = p2Ws
    .popAll()
    .find((m) => m.type === 'world:snapshot' && m.worldId === 'quest');
  assert.ok(p2QuestSnap && p2QuestSnap.type === 'world:snapshot');
  assert.ok(p2QuestSnap.quest && p2QuestSnap.quest.coOpCount === 2);
  p1Ws.popAll();

  // Teammates defeat all quest monsters across waves
  let completedReward = 0;
  let safety = 0;
  while (completedReward === 0 && safety < 25) {
    safety++;
    manager.tick(0.05);
    const snaps = p1Ws
      .popAll()
      .concat(p2Ws.popAll());
    const completedMsg = snaps.find((m) => m.type === 'quest:completed');
    if (completedMsg && completedMsg.type === 'quest:completed') {
      completedReward = completedMsg.rewardPowerPoints;
      assert.ok((completedMsg.rewardsByPlayer[p1Joined.playerId] ?? 0) > 0);
      assert.ok((completedMsg.rewardsByPlayer[p2Joined.playerId] ?? 0) > 0);
      break;
    }

    const latestSnap = [...snaps]
      .reverse()
      .find((m) => m.type === 'world:snapshot' && m.worldId === 'quest');
    if (!latestSnap || latestSnap.type !== 'world:snapshot') continue;

    const alive = latestSnap.monsters.filter((m) => !m.dead);
    for (let i = 0; i < alive.length; i++) {
      const target = alive[i];
      const hitter = i % 2 === 0 ? p1Ws : p2Ws;
      manager.handleMessage(
        asWs(hitter),
        JSON.stringify({
          type: 'combat:hit_monster',
          worldId: 'quest',
          monsterId: target.id,
          damage: target.maxHp,
          pushX: 1,
          pushY: 0,
          knockback: 0,
        })
      );
    }

    const afterHits = p1Ws.popAll().concat(p2Ws.popAll());
    const completedNow = afterHits.find((m) => m.type === 'quest:completed');
    if (completedNow && completedNow.type === 'quest:completed') {
      completedReward = completedNow.rewardPowerPoints;
      assert.ok((completedNow.rewardsByPlayer[p1Joined.playerId] ?? 0) > 0);
      assert.ok((completedNow.rewardsByPlayer[p2Joined.playerId] ?? 0) > 0);
      break;
    }
  }

  assert.ok(completedReward > 0, 'Co-op quest should complete and reward teammates');
});
