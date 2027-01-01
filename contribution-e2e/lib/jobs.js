// The tests in this folder. Each runs on its own, with its own report:
//   npm test <env>                        the default job (story contribution)
//   npm test <env> -j=remove-filtered     another job
const JOBS = {
  contribution: { spec: 'story-contribution.spec.js', title: 'Story contribution', report: (env) => env },
  'remove-filtered': { spec: 'remove-filtered.spec.js', title: 'Remove filtered-out photos', report: (env) => `${env}-remove-filtered` },
};
const DEFAULT_JOB = 'contribution';

function getJob(name = process.env.E2E_JOB || DEFAULT_JOB) {
  if (!Object.prototype.hasOwnProperty.call(JOBS, name)) {
    throw new Error(`Unknown job "${name}". Use one of: ${Object.keys(JOBS).join(', ')}`);
  }
  return { name, isDefault: name === DEFAULT_JOB, ...JOBS[name] };
}

/**
 * Takes the job out of the command-line arguments (after the environment).
 * "npm test rc -j=remove-filtered" reaches us as "rc remove-filtered": npm
 * keeps "-j" for itself and passes only the value. With "--job=", npm passes
 * it as npm_config_job. "-- -j=..." and "node run.js" pass it unchanged.
 */
function takeJob(args) {
  const rest = [];
  let name = process.env.npm_config_job || process.env.E2E_JOB;
  for (let i = 0; i < args.length; i += 1) {
    const m = args[i].match(/^(?:-j|--job)(?:=(.*))?$/);
    if (m) name = m[1] !== undefined ? m[1] : args[i += 1];
    else if (i === 0 && !args[i].startsWith('-') && !/[./]/.test(args[i])) name = args[i];
    else rest.push(args[i]);
  }
  return { job: getJob(name || DEFAULT_JOB), rest };
}

module.exports = { getJob, takeJob };
