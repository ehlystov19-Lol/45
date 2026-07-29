import asyncio
import json
import random
import time
import math
import os
from aiohttp import web

PORT = 3000
GRID_SIZE = 80
TICK_RATE = 60
QUADRANT_SIZE = 40

# 4 Corner Slots Configurations (80x80 Map)
SLOTS = [
    {'slot': 0, 'name': 'Северо-Запад', 'color': '#00f3ff', 'base_x': 3, 'base_y': 3, 'x_min': 0, 'x_max': 39, 'y_min': 0, 'y_max': 39},
    {'slot': 1, 'name': 'Северо-Восток', 'color': '#ff0055', 'base_x': 76, 'base_y': 3, 'x_min': 40, 'x_max': 79, 'y_min': 0, 'y_max': 39},
    {'slot': 2, 'name': 'Юго-Запад', 'color': '#00ff66', 'base_x': 3, 'base_y': 76, 'x_min': 0, 'x_max': 39, 'y_min': 40, 'y_max': 79},
    {'slot': 3, 'name': 'Юго-Восток', 'color': '#ffe600', 'base_x': 76, 'base_y': 76, 'x_min': 40, 'x_max': 79, 'y_min': 40, 'y_max': 79}
]

# Upgrade Costs & Multipliers (5 Levels)
UPGRADE_COSTS = {
    'wall': [0, 50, 100, 200, 400],
    'miner': [0, 80, 150, 300, 600],
    'barracks': [0, 150, 300, 500, 1000]
}

WALL_HP_BY_LVL = [150, 300, 500, 800, 1200]
MINER_INTERVALS = [10.0, 8.0, 6.0, 5.0, 3.0]
MINER_AMOUNTS = [1, 2, 3, 4, 5]
WARRIOR_HP_BY_LVL = [80, 140, 220, 350, 550]
WARRIOR_DMG_BY_LVL = [8, 16, 28, 45, 75]

# Game State
connected_sockets = {}  # socket_id -> ws
players = {}            # socket_id -> dict
buildings = {}          # building_id -> dict
warriors = {}           # warrior_id -> dict

battle_phase = False
last_income_time = time.time()

def get_available_slot():
    used_slots = {p['slot'] for p in players.values()}
    for s in range(4):
        if s not in used_slots:
            return s
    return None

def is_in_quadrant(slot, gx, gy):
    cfg = SLOTS[slot]
    return cfg['x_min'] <= gx <= cfg['x_max'] and cfg['y_min'] <= gy <= cfg['y_max']

async def broadcast(data):
    payload = json.dumps(data)
    for ws in list(connected_sockets.values()):
        if not ws.closed:
            try:
                await ws.send_str(payload)
            except Exception:
                pass

async def websocket_handler(request):
    ws = web.WebSocketResponse()
    await ws.prepare(request)

    slot = get_available_slot()
    if slot is None:
        await ws.send_json({
            'type': 'error',
            'message': 'Комната полна! Максимум 4 игрока.'
        })
        await ws.close()
        return ws

    player_id = hex(random.getrandbits(32))[2:]
    connected_sockets[player_id] = ws

    cfg = SLOTS[slot]
    player = {
        'id': player_id,
        'slot': slot,
        'name': f'Игрок {slot + 1}',
        'color': cfg['color'],
        'gold': 200,
        'upgrades': {'wall': 1, 'miner': 1, 'barracks': 1},
        'ready': False,
        'is_alive': True
    }
    players[player_id] = player

    # Base Castle
    castle_id = f'castle_{player_id}'
    buildings[castle_id] = {
        'id': castle_id,
        'owner_id': player_id,
        'slot': slot,
        'type': 'castle',
        'level': 1,
        'x': cfg['base_x'],
        'y': cfg['base_y'],
        'hp': 500,
        'max_hp': 500,
        'color': cfg['color']
    }

    # Send Init Packet
    await ws.send_json({
        'type': 'init',
        'id': player_id,
        'slot': slot,
        'slots_config': SLOTS,
        'grid_size': GRID_SIZE,
        'upgrade_costs': UPGRADE_COSTS
    })

    try:
        async for msg in ws:
            if msg.type == web.WSMsgType.TEXT:
                data = json.loads(msg.data)
                mtype = data.get('type')

                if mtype == 'join':
                    if data.get('name'):
                        player['name'] = str(data['name'])[:15]

                elif mtype == 'click_gold_mine':
                    now = time.time()
                    if now - player.get('last_mine_time', 0) >= 0.35:
                        player['last_mine_time'] = now
                        player['gold'] += 3
                        await ws.send_json({
                            'type': 'gold_mined',
                            'amount': 3,
                            'total_gold': player['gold']
                        })

                elif mtype == 'build':
                    btype = data.get('building_type')
                    gx = int(data.get('x', -1))
                    gy = int(data.get('y', -1))

                    if 0 <= gx < GRID_SIZE and 0 <= gy < GRID_SIZE:
                        if is_in_quadrant(slot, gx, gy):
                            cell_occupied = any(b['x'] == gx and b['y'] == gy for b in buildings.values())
                            if not cell_occupied:
                                cost = 0
                                lvl = player['upgrades'].get(btype, 1)
                                hp = 100

                                if btype == 'wall':
                                    cost = 20
                                    hp = WALL_HP_BY_LVL[lvl - 1]
                                elif btype == 'miner':
                                    cost = 50
                                    hp = 100
                                elif btype == 'barracks':
                                    cost = 100
                                    hp = 120

                                if cost > 0 and player['gold'] >= cost:
                                    player['gold'] -= cost
                                    bid = f'b_{hex(random.getrandbits(32))[2:]}'
                                    buildings[bid] = {
                                        'id': bid,
                                        'owner_id': player_id,
                                        'slot': slot,
                                        'type': btype,
                                        'level': lvl,
                                        'x': gx,
                                        'y': gy,
                                        'hp': hp,
                                        'max_hp': hp,
                                        'color': cfg['color']
                                    }

                                    if btype == 'barracks':
                                        w_hp = WARRIOR_HP_BY_LVL[lvl - 1]
                                        w_dmg = WARRIOR_DMG_BY_LVL[lvl - 1]
                                        w_count = lvl # 1 warrior at Lvl 1, 2 at Lvl 2, 3 at Lvl 3, 4 at Lvl 4, 5 at Lvl 5!
                                        for k in range(w_count):
                                            wid = f'w_{hex(random.getrandbits(32))[2:]}'
                                            warriors[wid] = {
                                                'id': wid,
                                                'owner_id': player_id,
                                                'slot': slot,
                                                'level': lvl,
                                                'x': gx + random.uniform(-0.4, 0.4),
                                                'y': gy + random.uniform(-0.4, 0.4),
                                                'hp': w_hp,
                                                'max_hp': w_hp,
                                                'damage': w_dmg,
                                                'speed': 0.06,
                                                'color': cfg['color']
                                            }

                elif mtype == 'upgrade_building':
                    btype = data.get('building_type')
                    if btype in player['upgrades']:
                        current_lvl = player['upgrades'][btype]
                        if current_lvl < 5:
                            cost = UPGRADE_COSTS[btype][current_lvl]
                            if player['gold'] >= cost:
                                player['gold'] -= cost
                                new_lvl = current_lvl + 1
                                player['upgrades'][btype] = new_lvl

                                # Upgrade ALL existing buildings of this type for player!
                                for b in buildings.values():
                                    if b['owner_id'] == player_id and b['type'] == btype:
                                        b['level'] = new_lvl
                                        if btype == 'wall':
                                            b['max_hp'] = WALL_HP_BY_LVL[new_lvl - 1]
                                            b['hp'] = b['max_hp']
                                        elif btype == 'barracks':
                                            # Spawn +1 extra warrior on upgrade
                                            wid = f'w_{hex(random.getrandbits(32))[2:]}'
                                            w_hp = WARRIOR_HP_BY_LVL[new_lvl - 1]
                                            w_dmg = WARRIOR_DMG_BY_LVL[new_lvl - 1]
                                            warriors[wid] = {
                                                'id': wid,
                                                'owner_id': player_id,
                                                'slot': slot,
                                                'level': new_lvl,
                                                'x': b['x'] + random.uniform(-0.4, 0.4),
                                                'y': b['y'] + random.uniform(-0.4, 0.4),
                                                'hp': w_hp,
                                                'max_hp': w_hp,
                                                'damage': w_dmg,
                                                'speed': 0.06,
                                                'color': cfg['color']
                                            }

                                if btype == 'barracks':
                                    for w in warriors.values():
                                        if w['owner_id'] == player_id:
                                            w['level'] = new_lvl
                                            w['max_hp'] = WARRIOR_HP_BY_LVL[new_lvl - 1]
                                            w['hp'] = w['max_hp']
                                            w['damage'] = WARRIOR_DMG_BY_LVL[new_lvl - 1]

                elif mtype == 'toggle_ready':
                    player['ready'] = not player['ready']
                    check_battle_start()

                elif mtype == 'ping':
                    await ws.send_json({'type': 'pong'})

    finally:
        connected_sockets.pop(player_id, None)
        players.pop(player_id, None)
        for bid in [bid for bid, b in buildings.items() if b['owner_id'] == player_id]:
            buildings.pop(bid, None)
        for wid in [wid for wid, w in warriors.items() if w['owner_id'] == player_id]:
            warriors.pop(wid, None)
        check_battle_start()

    return ws

def check_battle_start():
    global battle_phase
    if len(players) == 0:
        battle_phase = False
        return

    ready_count = sum(1 for p in players.values() if p['ready'])
    total = len(players)

    required = max(1, math.ceil(total * 0.75))
    if ready_count >= required:
        battle_phase = True
    else:
        battle_phase = False

async def game_loop():
    global last_income_time, battle_phase
    while True:
        await asyncio.sleep(1 / TICK_RATE)
        now = time.time()

        # 1. Automatic Gold Miner Income based on level (Lvl 1: +1g/10s, Lvl 2: +2g/8s, Lvl 3: +3g/6s, Lvl 4: +4g/5s, Lvl 5: +5g/3s)
        for b in buildings.values():
            if b['type'] == 'miner':
                lvl = max(1, min(5, b.get('level', 1)))
                interval = MINER_INTERVALS[lvl - 1]
                amount = MINER_AMOUNTS[lvl - 1]

                last_payout = b.get('last_payout', 0)
                if now - last_payout >= interval:
                    b['last_payout'] = now
                    owner = players.get(b['owner_id'])
                    if owner:
                        owner['gold'] += amount

        # 2. Battle Phase Combat
        if battle_phase:
            w_list = list(warriors.values())
            b_list = list(buildings.values())

            AGGRO_RADIUS = 4.0

            for w in w_list:
                if w['hp'] <= 0:
                    continue

                # 1. Primary target: Enemy Castles
                castles = [b for b in b_list if b['owner_id'] != w['owner_id'] and b['type'] == 'castle' and b['hp'] > 0]
                
                # 2. Sensor check: Enemy obstacles (walls/miners/barracks) or warriors within 4 grid cells
                nearby_obstacles = [b for b in b_list if b['owner_id'] != w['owner_id'] and b['hp'] > 0 and math.hypot(b['x'] - w['x'], b['y'] - w['y']) <= AGGRO_RADIUS]
                nearby_warriors = [other for other in w_list if other['owner_id'] != w['owner_id'] and other['hp'] > 0 and math.hypot(other['x'] - w['x'], other['y'] - w['y']) <= AGGRO_RADIUS]

                target = None
                if nearby_obstacles or nearby_warriors:
                    # Target closest enemy obstacle or warrior inside 4-cell circle!
                    candidates = nearby_obstacles + nearby_warriors
                    candidates.sort(key=lambda t: math.hypot(t['x'] - w['x'], t['y'] - w['y']))
                    target = candidates[0]
                elif castles:
                    # Otherwise march directly toward closest enemy Castle!
                    castles.sort(key=lambda t: math.hypot(t['x'] - w['x'], t['y'] - w['y']))
                    target = castles[0]
                else:
                    # Fallback: any remaining enemy structure
                    remaining = [b for b in b_list if b['owner_id'] != w['owner_id'] and b['hp'] > 0]
                    if remaining:
                        remaining.sort(key=lambda t: math.hypot(t['x'] - w['x'], t['y'] - w['y']))
                        target = remaining[0]

                if target:
                    dist = math.hypot(target['x'] - w['x'], target['y'] - w['y'])
                    if dist > 0.8:
                        dx = target['x'] - w['x']
                        dy = target['y'] - w['y']
                        w['x'] += (dx / dist) * w['speed']
                        w['y'] += (dy / dist) * w['speed']
                    else:
                        target['hp'] -= w['damage'] * (1 / TICK_RATE) * 3

            for wid in [wid for wid, w in warriors.items() if w['hp'] <= 0]:
                warriors.pop(wid, None)

            destroyed_castles = []
            for bid in [bid for bid, b in buildings.items() if b['hp'] <= 0]:
                b = buildings.pop(bid, None)
                if b and b['type'] == 'castle':
                    destroyed_castles.append(b['owner_id'])

            for p_id in destroyed_castles:
                p = players.get(p_id)
                if p:
                    p['is_alive'] = False

        ready_count = sum(1 for p in players.values() if p['ready'])
        total_players = len(players)

        snapshot = {
            'type': 'state',
            'battle_phase': battle_phase,
            'ready_count': ready_count,
            'total_players': total_players,
            'players': list(players.values()),
            'buildings': list(buildings.values()),
            'warriors': list(warriors.values())
        }
        await broadcast(snapshot)

async def init_app():
    app = web.Application()
    app.router.add_get('/ws', websocket_handler)
    public_dir = os.path.join(os.path.dirname(__file__), 'public')
    app.router.add_static('/', public_dir, show_index=True)
    return app

if __name__ == '__main__':
    loop = asyncio.new_event_loop()
    asyncio.set_event_loop(loop)
    app = loop.run_until_complete(init_app())

    runner = web.AppRunner(app)
    loop.run_until_complete(runner.setup())
    site = web.TCPSite(runner, '0.0.0.0', PORT)
    loop.run_until_complete(site.start())

    print(f"Kingdom Strategy Server with Upgrades running on http://localhost:{PORT}")
    loop.create_task(game_loop())
    
    try:
        loop.run_forever()
    except KeyboardInterrupt:
        pass
