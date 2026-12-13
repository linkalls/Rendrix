import { expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { QuizVisual, quizConfig, quizCueSeconds, quizRunSpec } from "../benchmarks/quiz-workload";
test("sustained quiz repeats the frame and audio clocks without stretching cues", () => {
  expect(quizRunSpec(1)).toEqual({ config: quizConfig, cueSeconds: [...quizCueSeconds] });
  const run = quizRunSpec(3);
  expect(run.config).toEqual({ width:1280, height:720, fps:30, durationInFrames:1890 });
  expect(run.cueSeconds).toEqual([
    0.2, 6.2, 7.2, 13.2, 14.2, 20.2, 21.2, 27.2, 28.2, 34.2, 35.2, 41.2, 42.2, 48.2, 49.2, 55.2, 56.2, 62.2,
  ]);
  expect(renderToStaticMarkup(<QuizVisual frame={0}/>)).toEqual(renderToStaticMarkup(<QuizVisual frame={1260}/>));
  expect(renderToStaticMarkup(<QuizVisual frame={629}/>)).toEqual(renderToStaticMarkup(<QuizVisual frame={1889}/>));
  expect(() => quizRunSpec(0)).toThrow("1 to 4");
  expect(() => quizRunSpec(2.5)).toThrow("1 to 4");
  expect(() => quizRunSpec(5)).toThrow("1 to 4");
});
