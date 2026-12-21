/**
 * Grounding evaluation for the Matrix API chat endpoint.
 *
 * Runs a fixed set of questions about REM / RADARCharts against the live
 * /api/chat endpoint and checks that the answer contains the expected fact.
 * This is the measurable "training" check: the model is grounded in the
 * repository knowledge index, and this script proves it answers from it.
 *
 * Usage: node tests/matrix-api-eval.mjs [baseUrl]
 */

const baseUrl = (process.argv[2] || process.env.MATRIX_API_BASE || 'https://radarmatrix-api.onrender.com').replace(/\/$/, '');

const cases = [
  { question: 'What is RADARCharts by REM?', expect: /music|artist|discovery|visibility/i },
  { question: 'What is the RADARCharts manifesto?', expect: /protect the music/i },
  { question: 'Which city is RADARCharts\' primary market?', expect: /abuja/i },
  { question: 'What is RADARMe?', expect: /artist success|operating system/i },
  { question: 'What is The Motherland?', expect: /female|women|community/i },
  { question: 'What does REM stand for?', expect: /royal empire management/i },
];

let passed = 0;
for (const testCase of cases) {
  const startedAt = Date.now();
  try {
    const response = await fetch(`${baseUrl}/api/chat`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ message: testCase.question }),
    });
    const payload = await response.json();
    const reply = payload?.data?.reply || '';
    const ok = response.ok && testCase.expect.test(reply);
    if (ok) passed += 1;
    console.log(`${ok ? 'PASS' : 'FAIL'}  ${testCase.question}  (${Date.now() - startedAt}ms, ${payload?.data?.model || payload?.error?.code || 'no model'})`);
    if (!ok) console.log(`      reply: ${reply.slice(0, 200) || JSON.stringify(payload?.error)}`);
  } catch (error) {
    console.log(`FAIL  ${testCase.question}  (${error.message})`);
  }
}
console.log(`\n${passed}/${cases.length} grounded answers`);
process.exit(passed === cases.length ? 0 : 1);
