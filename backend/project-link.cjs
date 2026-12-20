const {readFileSync} = require('node:fs');
const {resolve} = require('node:path');

// A server credential, separate from the browser's local Sales token.
async function requestProject(staff, request, app = 'Spec') {
  const tokenPath = process.env.TXTUR_PROJECT_SERVICE_TOKEN_FILE ||
    resolve(__dirname, '../../Thread/thread-beta/.sales-bridge/project-service-token');
  try {
    const token = readFileSync(tokenPath, 'utf8').trim();
    const host = process.env.TXTUR_PROJECT_SERVICE_URL || 'http://127.0.0.1:60459';
    const response = await fetch(new URL('/projects', host), {
      method: 'POST',
      headers: {'Content-Type': 'application/json', 'X-TXTUR-Project-Service': token},
      body: JSON.stringify({app, actor: {email: staff.email, name: staff.name, showroom: staff.showroom || ''}, request}),
      signal: AbortSignal.timeout(5000),
    });
    const data = await response.json();
    if (!response.ok) throw Object.assign(new Error(data.error || 'Project request failed.'), {projectResponse: true});
    return data;
  } catch (error) {
    if (error.projectResponse) throw error;
    throw Error('The shared project service is unavailable. Try again before changing the project.');
  }
}
module.exports = {requestProject};
