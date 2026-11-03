with open('src/components/ui/charts.tsx', 'r', encoding='utf-8') as f:
    content = f.read()

target1 = """  selectedDate?: string;
  onInteractionChange?: (active: boolean) => void;
  className?: string;
}"""

replacement1 = """  selectedDate?: string;
  isBackfilling?: boolean;
  onInteractionChange?: (active: boolean) => void;
  className?: string;
}"""

assert target1 in content, "target1 not found"
content = content.replace(target1, replacement1)

target2 = """  selectedDate,
  onInteractionChange,
  className = "",
}: AreaChartProps) {"""

replacement2 = """  selectedDate,
  isBackfilling = false,
  onInteractionChange,
  className = "",
}: AreaChartProps) {"""

assert target2 in content, "target2 not found"
content = content.replace(target2, replacement2)

target3 = """          </div>

          <div className="flex items-center gap-1">"""

replacement3 = """          </div>

          {isBackfilling && (
            <div className="flex items-center gap-1.5 rounded-full bg-cyan-500/10 px-2.5 py-0.5 text-[9px] font-semibold text-cyan-300 ring-1 ring-cyan-500/30 animate-pulse">
              <span className="h-1.5 w-1.5 rounded-full bg-cyan-400"></span>
              <span>Syncing 24H history...</span>
            </div>
          )}

          <div className="flex items-center gap-1">"""

assert target3 in content, "target3 not found"
content = content.replace(target3, replacement3)

with open('src/components/ui/charts.tsx', 'w', encoding='utf-8') as f:
    f.write(content)
print("Updated charts.tsx successfully")

