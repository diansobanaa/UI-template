with open('src/app/page.tsx', 'r', encoding='utf-8') as f:
    c = f.read()

target1 = '''                  <EnvironmentalMatrixGrid
                    metrics={metrics as any}
                    range={range}
                    telemetrySnapshot={telemetrySnapshot}
                    selectedDate={selectedDate}
                    complexId={complex.id}
                    ghId={gh.id}
                    onInteractionChange={(activeInter) => {
                      if (activeInter) setMetricCarouselLocked(true);
                    }}
                  />'''

rep1 = '''                  <EnvironmentalMatrixGrid
                    metrics={metrics as any}
                    range={range}
                    telemetrySnapshot={telemetrySnapshot}
                    selectedDate={selectedDate}
                    complexId={complex.id}
                    ghId={gh.id}
                    onInteractionChange={(activeInter) => {
                      if (activeInter) setMetricCarouselLocked(true);
                    }}
                    isBackfilling={streamStatus.isBackfilling}
                  />'''

if target1 in c:
    c = c.replace(target1, rep1)
    print("Replaced in src/app/page.tsx")
    with open('src/app/page.tsx', 'w', encoding='utf-8') as f:
        f.write(c)
else:
    print("Target 1 not found")

with open('src/app/greenhouse/[ghId]/page.tsx', 'r', encoding='utf-8') as f:
    c2 = f.read()

target2 = '''                      <EnvironmentalMatrixGrid
                        metrics={metrics as any}
                        range={range}
                        telemetrySnapshot={telemetrySnapshot}
                        selectedDate={selectedDate}
                        complexId={complex?.id ?? ""}
                        ghId={gh?.id ?? ""}
                        onInteractionChange={(activeInter) => {
                          if (activeInter) setMetricCarouselLocked(true);
                        }}
                      />'''

rep2 = '''                      <EnvironmentalMatrixGrid
                        metrics={metrics as any}
                        range={range}
                        telemetrySnapshot={telemetrySnapshot}
                        selectedDate={selectedDate}
                        complexId={complex?.id ?? ""}
                        ghId={gh?.id ?? ""}
                        onInteractionChange={(activeInter) => {
                          if (activeInter) setMetricCarouselLocked(true);
                        }}
                        isBackfilling={stream.isBackfilling}
                      />'''

if target2 in c2:
    c2 = c2.replace(target2, rep2)
    print("Replaced in src/app/greenhouse/[ghId]/page.tsx")
    with open('src/app/greenhouse/[ghId]/page.tsx', 'w', encoding='utf-8') as f:
        f.write(c2)
else:
    print("Target 2 not found")

