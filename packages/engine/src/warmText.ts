// Fixed warm-up text (N5): written for this package, not taken from any corpus,
// chosen to drive most scanners of the Luau grammar past the provider's combine
// threshold. test/exactness.ts checks it shares no line of 24+ characters with
// the conformance or full corpora.
const block = () => String.raw`--!strict
--[[ Warm-up module for the highlighter.
  @param shelf the shelf to stock
  ` + "```luau" + String.raw`
  local crate = Stock.open("north", 3)
  ` + "```" + String.raw`
]]
--[==[ level two ]] still inside ]==]
local Stock = {}
Stock.__index = Stock

export type Aisle<T> = { name: string, items: { T }, limit: number? }
export type Handler = (crate: Crate, reason: "spill" | "late" | "ok") -> boolean
type Crate = typeof(setmetatable({} :: { weight: number, tag: string }, Stock))
type Pair<K, V> = { key: K, value: V } & { stamp: number }
type Variadic = (...number) -> ...string

local DEFAULT_LIMIT: number = 0x1F + 0b1010 + 1_000 + 2.5e3 + .75
local PLANNER = [[
multi-line long string with "quotes" and 'ticks'
]]
local escaped = "tab\tnewline\nunicode\u{1F600}hex\x41dec\065z\z
  continued"
local single = 'it''s fine' .. 'back\\slash'

local function clamp(value: number, low: number, high: number): number
	if value < low then
		return low
	elseif value > high then
		return high
	end
	return value
end

function Stock.open(name: string, depth: number?): Aisle<Crate>
	local self = setmetatable({ name = name, items = {}, limit = depth or DEFAULT_LIMIT }, Stock)
	for index = 1, (depth or 2) do
		table.insert(self.items, { weight = index * 1.5, tag = ` + "`crate-{index}-{name:upper()}`" + String.raw` })
	end
	return self :: any
end

function Stock:weigh(filter: ((Crate) -> boolean)?): number
	local total = 0
	for _, crate in ipairs(self.items) do
		if filter == nil or filter(crate) then
			total += crate.weight
		else
			continue
		end
	end
	return total
end

@native
local function spin(n: number): { number }
	local out = table.create(n, 0)
	local i = 0
	while i < n do
		i += 1
		out[i] = bit32.band(i * 31, 0xFF) // 2 % 7 ^ 2
	end
	repeat
		i -= 1
	until i <= 0 or not (out[1] ~= nil)
	return out
end

local mode = if DEFAULT_LIMIT > 10 then "wide" elseif DEFAULT_LIMIT == 0 then "none" else "narrow"
local report = string.format("%s:%d:%5.2f", mode, #PLANNER, math.floor(math.pi * 100) / 100)
local lookup: { [string]: Handler } = {
	spill = function(crate, reason) return crate.weight > 2 and reason ~= "ok" end,
	["late"] = function(_, reason: "spill" | "late" | "ok") return reason == "late" end,
}
local tagged = ` + "`{report} and {lookup.spill ~= nil} and {`nested {mode}`}`" + String.raw`
local co = coroutine.wrap(function(...: any)
	local packed = table.pack(...)
	coroutine.yield(select("#", ...), packed.n)
end)
local ok, err = pcall(error, { code = 42, message = "boom" }, 2)
print(ok, err, co, tagged, typeof(Stock), getmetatable(Stock) == nil)
assert(type(clamp) == "function", "clamp must be a function")
local vec = Vector3.new(1, 2, 3) * CFrame.Angles(0, math.rad(90), 0).LookVector
game:GetService("Players").PlayerAdded:Connect(function(player: Player) player.Name ..= "!" end)
return Stock
`;

/** About 430 lines: the block five times with renamed identifiers. A function, so an unused warm-up tree-shakes away. */
export function warmText(): string {
  return ["Stock", "Shelf", "Crate", "Pallet", "Depot"].map(name => block().replaceAll("Stock", name)).join("\n");
}
