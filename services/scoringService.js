function calculateScore({ passedCases, totalCases, startTime, deadline, submittedAt }) {
  if (totalCases === 0) {
    return { correctnessMarks: 0, speedBonus: 0, totalMarks: 0, timeTakenSeconds: 0 };
  }

  const totalDurationMs = deadline - startTime;
  const remainingMs = Math.max(0, deadline - submittedAt);
  const timeTakenSeconds = Math.max(0, (submittedAt - startTime) / 1000);

  const correctnessMarks = Number(((passedCases / totalCases) * 80).toFixed(2));

  let speedBonus = 0;
  if (passedCases === totalCases && totalDurationMs > 0) {
    speedBonus = Number((20 * (remainingMs / totalDurationMs)).toFixed(2));
  }

  const totalMarks = Number((correctnessMarks + speedBonus).toFixed(2));

  return {
    correctnessMarks,
    speedBonus,
    totalMarks,
    timeTakenSeconds: Number(timeTakenSeconds.toFixed(2))
  };
}

module.exports = { calculateScore };