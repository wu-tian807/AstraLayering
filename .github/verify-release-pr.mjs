import { execFileSync } from 'node:child_process';

const { GITHUB_REPOSITORY: repository, GITHUB_SHA: commit } = process.env;
const tree = execFileSync('git', ['rev-parse', commit + '^{tree}'], { encoding: 'utf8' }).trim();

function githubApi(path, query = {}) {
  const fields = Object.entries(query).flatMap(([name, value]) => ['-f', name + '=' + value]);
  return JSON.parse(execFileSync('gh', ['api', '--method', 'GET', 'repos/' + repository + '/' + path, ...fields], {
    encoding: 'utf8',
  }));
}

const pullRequests = githubApi('commits/' + commit + '/pulls');
const release = pullRequests.find(pr => pr.merged_at && pr.base.ref === 'main' && pr.merge_commit_sha === commit);
if (!release) throw new Error('Automatic publication requires a merged release PR. Use the manual release workflow to verify this commit.');

const platforms = ['Linux', 'Windows', 'macOS'];
// The PR merge commit can differ from the published commit even when their source trees match.
const prefix = 'verified-pr-' + release.number + '-' + tree + '-';
for (const workflow of ['pr.yml', 'release-checks.yml']) {
  const { workflow_runs: runs } = githubApi('actions/workflows/' + workflow + '/runs', {
    event: 'pull_request',
    head_sha: release.head.sha,
    status: 'success',
    per_page: 30,
  });
  let verified = false;
  for (const run of runs) {
    const { artifacts } = githubApi('actions/runs/' + run.id + '/artifacts', { per_page: 100 });
    const names = new Set(artifacts.filter(artifact => !artifact.expired).map(artifact => artifact.name));
    if (platforms.every(platform => names.has(prefix + platform))) {
      console.log(workflow + ' verified tree ' + tree + ' in ' + run.html_url);
      verified = true;
      break;
    }
  }
  if (!verified) {
    throw new Error(workflow + ' lacks three passing checks for PR #' + release.number + ' and tree ' + tree +
      '. Use the manual release workflow to verify this commit.');
  }
}
