local prefix, task, route, outcome = KEYS[1], ARGV[1], ARGV[2], ARGV[3]
local receipt = prefix .. 'task:' .. task
local active = prefix .. 'active:' .. route
local leased = redis.call('HGET', receipt, 'leased')
if leased ~= route and not redis.call('ZSCORE', active, task) then return 0 end
local start = tonumber(redis.call('HGET', receipt, 'start:' .. route))
local spec = redis.call('HGET', receipt, 'spec')
if not spec or not start then return 0 end
local stats = prefix .. spec .. ':' .. route
local clock = redis.call('TIME')
local now = tonumber(clock[1]) * 1000 + math.floor(tonumber(clock[2]) / 1000)
if outcome == 'accepted' then
    -- An unfinished poll can restore a pruned score after a long polling gap.
    -- A late poll after completion/replacement must never resurrect its lease.
    if leased ~= route then return 0 end
    redis.call('ZADD', active, now + tonumber(ARGV[5]) * 1000, task)
    redis.call('EXPIRE', active, ARGV[5])
    if redis.call('TTL', receipt) < tonumber(ARGV[5]) then redis.call('EXPIRE', receipt, ARGV[5]) end
    return 1
end
redis.call('ZREM', active, task)
if leased == route then redis.call('HDEL', receipt, 'leased') end
if outcome == 'unknown' then return 0 end
local target = tonumber(redis.call('HGET', stats, 'target')) or 2
local function resetWindow()
    redis.call('HDEL', stats, 'samples', 'first', 'end', 'sum')
end
if outcome == 'refused' or outcome == 'failure' or outcome == 'terminal_failure' then
    local streak = redis.call('HINCRBY', stats, 'streak', 1)
    redis.call('HINCRBY', stats, outcome == 'refused' and 'refused' or 'failure', 1)
    if outcome == 'refused' or streak >= 2 then
        redis.call('SET', prefix .. 'cool:' .. route, now + 30000, 'EX', 30)
        redis.call('HSET', stats, 'target', math.max(1, math.floor(target / 2)))
        resetWindow()
    end
else
    redis.call('HINCRBY', stats, 'success', 1)
    redis.call('HSET', stats, 'streak', 0)
    local price = redis.call('HGET', receipt, route)
    redis.call('HINCRBYFLOAT', stats, 'successful_catalog_cost', price)
    local done = tonumber(ARGV[4]) * 1000
    if outcome == 'immediate' then done = now end
    if done >= start and done <= now then
        local elapsed = math.max(1, done - start)
        redis.call('HINCRBY', stats, 'timed', 1)
        redis.call('HINCRBY', stats, 'latency_ms', elapsed)
        redis.call('HINCRBY', stats, 'observation_lag_ms', now - done)
        local base = tonumber(redis.call('HGET', stats, 'baseline_ms')) or elapsed
        local load = tonumber(redis.call('HGET', receipt, 'load:' .. route)) or 0
        if load >= target then
            local window = redis.call('HMGET', stats, 'first', 'end', 'previous_rate')
            -- Idle periods between bursts do not measure saturated throughput.
            if window[2] and start - tonumber(window[2]) > math.max(60000, 4 * base) then
                resetWindow()
                window[1], window[2] = false, false
            end
            local first = math.min(start, tonumber(window[1]) or start)
            local last = math.max(done, tonumber(window[2]) or done)
            redis.call('HSET', stats, 'first', first, 'end', last)
            local count = redis.call('HINCRBY', stats, 'samples', 1)
            local sum = redis.call('HINCRBY', stats, 'sum', elapsed)
            if count >= math.max(4, target) then
                local rate = count * 1000 / math.max(1, last - first)
                local previous = tonumber(window[3]) or 0
                if sum / count > 1.5 * base or rate < 0.85 * previous then
                    target = math.max(1, math.floor(target / 2))
                elseif previous == 0 or rate >= previous * 1.05 then
                    target = math.min(64, target + 1)
                end
                redis.call('HSET', stats, 'target', target, 'previous_rate', rate)
                resetWindow()
            end
        end
        if load < target then base = 0.9 * base + 0.1 * elapsed end
        redis.call('HSET', stats, 'baseline_ms', base)
    end
end
if (outcome == 'success' or outcome == 'immediate' or outcome == 'terminal_failure') and
    not redis.call('HGET', receipt, 'leased') then
    redis.call('DEL', receipt)
end
redis.call('EXPIRE', stats, 604800)
return 1
