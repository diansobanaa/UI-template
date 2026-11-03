const fs = require('fs');
const filePath = 'src/app/greenhouse/[ghId]/page.tsx';
let raw = fs.readFileSync(filePath, 'utf8');
const isCrlf = raw.includes('\r\n');
let content = raw.replace(/\r\n/g, '\n');

// 1. Add chartEvents
const target1 = `  const resetMetricCarousel = () => {
    setMetricCarouselLocked(false);
  };`;

const replacement1 = `  const resetMetricCarousel = () => {
    setMetricCarouselLocked(false);
  };

  const chartEvents = useMemo(() => {
    const list: Array<{
      time: string;
      title: string;
      type: "fertigation" | "schedule";
      status?: string;
      details?: string;
      waterL?: number;
      recipeName?: string;
    }> = [];
    (gh.history || []).forEach((h) => {
      list.push({
        time: h.time,
        title: \`\${h.recipeName || "Fertigation"} (\${h.waterL ?? 0}L)\`,
        type: "fertigation",
        status: h.result,
        details: \`Recipe: \${h.recipeName || "Standard"} • \${h.waterL ?? 0}L • Duration: \${h.durationMin ?? "–"}m\`,
        waterL: h.waterL,
        recipeName: h.recipeName,
      });
    });
    (gh.fertigationSchedules || []).forEach((s) => {
      if (!list.some((it) => it.time === s.time)) {
        list.push({
          time: s.time,
          title: \`Schedule: \${s.name}\`,
          type: "schedule",
          status: s.status,
          details: \`Trigger: \${s.trigger}\`,
        });
      }
    });
    return list;
  }, [gh.history, gh.fertigationSchedules]);`;

if (!content.includes(target1)) {
  console.error("target1 not found!");
  process.exit(1);
}
content = content.replace(target1, replacement1);

// 2. Update matrix AreaChart
const target2 = `                            <div className="mt-2 h-[155px]">
                              <AreaChart
                                points={itemPoints}
                                color={item.color}
                                height={155}
                                unit={item.unit}
                              />
                            </div>`;

const replacement2 = `                            <div className="mt-2 h-[155px]">
                              <AreaChart
                                points={itemPoints}
                                color={item.color}
                                height={155}
                                unit={item.unit}
                                metricId={item.id}
                                metricLabel={item.label}
                                sensorName={
                                  item.id === "temperature" || item.id === "humidity"
                                    ? "DHT22"
                                    : item.id === "waterTemperature"
                                    ? "DS18B20"
                                    : item.id === "light"
                                    ? "BH1750"
                                    : item.id === "tank"
                                    ? "Ultrasonic Level"
                                    : "Flow Meter"
                                }
                                selectedDate={selectedDate}
                                enableTooltip={true}
                                enableZoom={true}
                                onInteractionChange={(activeInter) => {
                                  if (activeInter) setMetricCarouselLocked(true);
                                }}
                              />
                            </div>`;

if (!content.includes(target2)) {
  console.error("target2 not found!");
  process.exit(1);
}
content = content.replace(target2, replacement2);

// 3. Update single AreaChart
const target3 = `                        <div className="mt-1 h-[245px]">
                          <AreaChart
                            key={\`\${gh.id}-\${metric}-\${range}-\${selectedDate}\`}
                            points={activePoints}
                            color="#22d3a1"
                            height={245}
                            unit={active.unit}
                          />
                        </div>`;

const replacement3 = `                        <div className="mt-1 h-[245px]">
                          <AreaChart
                            key={\`\${gh.id}-\${metric}-\${range}-\${selectedDate}\`}
                            points={activePoints}
                            color="#22d3a1"
                            height={245}
                            unit={active.unit}
                            metricId={active.id}
                            metricLabel={active.label}
                            sensorName={
                              active.id === "temperature" || active.id === "humidity"
                                ? "DHT22"
                                : active.id === "waterTemperature"
                                ? "DS18B20"
                                : active.id === "light"
                                ? "BH1750"
                                : active.id === "tank"
                                ? "Ultrasonic Level"
                                : "Flow Meter"
                            }
                            multiSeries={metrics.map((m) => ({
                              id: m.id,
                              label: m.label,
                              unit: m.unit,
                              color: m.color,
                              points: (m as unknown as { ranges: Record<RangeId, typeof m.points> }).ranges[range],
                              sensorName:
                                m.id === "temperature" || m.id === "humidity"
                                  ? "DHT22"
                                  : m.id === "waterTemperature"
                                  ? "DS18B20"
                                  : m.id === "light"
                                  ? "BH1750"
                                  : m.id === "tank"
                                  ? "Ultrasonic Level"
                                  : "Flow Meter",
                            }))}
                            events={chartEvents}
                            selectedDate={selectedDate}
                            enableTooltip={true}
                            enableZoom={true}
                            onInteractionChange={(activeInter) => {
                              if (activeInter) setMetricCarouselLocked(true);
                            }}
                          />
                        </div>`;

if (!content.includes(target3)) {
  console.error("target3 not found!");
  process.exit(1);
}
content = content.replace(target3, replacement3);

if (isCrlf) {
  content = content.replace(/\n/g, '\r\n');
}

fs.writeFileSync(filePath, content, 'utf8');
console.log("Successfully updated src/app/greenhouse/[ghId]/page.tsx!");
