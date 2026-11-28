-- The task receipt and all route keys share the channel hash tag.
local prefix, task, spec, ttl = KEYS[1], ARGV[1], ARGV[2], tonumber(ARGV[3])
local receipt = prefix .. 'task:' .. task
-- A client can retry EVAL after losing the Redis reply. Reuse that choice.
local leased = redis.call('HGET', receipt, 'leased')
if leased and redis.call('ZSCORE', prefix .. 'active:' .. leased, task) then
    for i = 4, #ARGV, 2 do
        if ARGV[i] == leased then return (i - 2) / 2 end
    end
end
if spec == '' then
    spec = redis.call('HGET', receipt, 'spec')
    if not spec then return 0 end
end
local clock = redis.call('TIME')
local now = tonumber(clock[1]) * 1000 + math.floor(tonumber(clock[2]) / 1000)
local cycle = prefix .. 'sequence:' .. spec
local seq = redis.call('INCR', cycle)
redis.call('EXPIRE', cycle, 604800)
local best, bestClass, bestLoad, bestPrice, bestLast
for i = 4, #ARGV, 2 do
    local route, price = ARGV[i], tonumber(ARGV[i+1])
    if price == 0 then price = tonumber(redis.call('HGET', receipt, route)) end
    if not price then return 0 end
    local active = prefix .. 'active:' .. route
    local stats = prefix .. spec .. ':' .. route
    redis.call('ZREMRANGEBYSCORE', active, '-inf', now)
    local outstanding = redis.call('ZCARD', active)
    local values = redis.call('HMGET', stats, 'target', 'last')
    local target, last = tonumber(values[1]) or 2, tonumber(values[2]) or 0
    local cool = tonumber(redis.call('GET', prefix .. 'cool:' .. route)) or 0
    local class = (cool > now and 2 or 0) + (outstanding >= target and 1 or 0)
    -- Prefer cost below target, relative load above target.
    local pressure = outstanding >= target and outstanding / target or 0
    local priority, tie = price, last
    if seq % 32 == 0 and class == 0 then priority, tie = last, price end
    if not best or class < bestClass or (class == bestClass and
        (pressure < bestLoad or (pressure == bestLoad and
        (priority < bestPrice or (priority == bestPrice and tie < bestLast))))) then
        best, bestClass, bestLoad, bestPrice, bestLast = i, class, pressure, priority, tie
    end
    redis.call('HSET', receipt, route, price)
end
local route = ARGV[best]
local active = prefix .. 'active:' .. route
local stats = prefix .. spec .. ':' .. route
-- A lost HTTP response or a failed parse will never deliver a terminal event.
-- Use a short provisional lease until the host has a pollable task.
redis.call('ZADD', active, now + math.min(ttl, 900) * 1000, task)
redis.call('EXPIRE', active, ttl)
redis.call('HSET', stats, 'last', seq)
redis.call('EXPIRE', stats, 604800)
redis.call('HSET', receipt, 'spec', spec, 'leased', route, 'start:' .. route, now, 'load:' .. route, redis.call('ZCARD', active))
redis.call('EXPIRE', receipt, ttl)
return (best - 2) / 2
