const axios = require('axios');

const JUDGE0_URL = process.env.JUDGE0_API_URL || 'https://judge0-ce.p.rapidapi.com';
const JUDGE0_KEY = process.env.JUDGE0_API_KEY;
const JUDGE0_HOST = process.env.JUDGE0_API_HOST || 'judge0-ce.p.rapidapi.com';

async function runSingleTestCase(sourceCode, languageId, stdin, expectedOutput) {
  const response = await axios.post(
    `${JUDGE0_URL}/submissions?base64_encoded=false&wait=true`,
    {
      source_code: sourceCode,
      language_id: languageId,
      stdin: stdin,
      expected_output: expectedOutput,
      cpu_time_limit: 2.0,
      memory_limit: 128000
    },
    {
      headers: {
        'Content-Type': 'application/json',
        'x-rapidapi-key': JUDGE0_KEY,
        'x-rapidapi-host': JUDGE0_HOST
      },
      timeout: 15000
    }
  );

  const result = response.data;
  const statusId = result.status?.id;
  // Status 3 = Accepted
  const passed = statusId === 3;
  return {
    passed,
    statusDescription: result.status?.description || 'Unknown',
    stdout: (result.stdout || '').trim(),
    stderr: result.stderr || result.compile_output || ''
  };
}

async function evaluateSubmission(sourceCode, languageId, testCases) {
  let passedCount = 0;
  let lastStatus = 'Accepted';

  for (const tc of testCases) {
    try {
      const res = await runSingleTestCase(
        sourceCode,
        languageId,
        tc.input,
        tc.expected_output
      );
      if (res.passed) {
        passedCount++;
      } else {
        lastStatus = res.statusDescription;
      }
    } catch (err) {
      console.error('Judge0 Error:', err.message);
      lastStatus = 'Evaluation Error / Rate Limit';
      break;
    }
  }

  return {
    passedCount,
    totalCases: testCases.length,
    status: passedCount === testCases.length ? 'Accepted' : lastStatus
  };
}

module.exports = { evaluateSubmission };