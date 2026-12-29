import { createHash } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';

const parents = [2391, 2449, 2465];
export const workstreamQuery =
  '{repository(owner:"BradGroux",name:"veritas-kanban"){' +
  parents
    .map(
      (n) => `p${n}:issue(number:${n}){number body milestone{title} subIssues(first:100){
    totalCount nodes{number body milestone{title} blockedBy(first:50){
      totalCount nodes{number state repository{nameWithOwner}}
    }}
  }}`
    )
    .join(' ') +
  '}}';

export function inventory(repository) {
  let pending = 0;
  const list = (connection) => {
    if (connection.nodes.length !== connection.totalCount)
      throw Error('Incomplete workstream list');
    return connection.nodes;
  };
  const checks = (issue) => {
    if (issue.milestone?.title !== 'v7.0.0') throw Error('Check milestone for #' + issue.number);
    return [...issue.body.matchAll(/^[ \t]*[-*] \[([ xX])\] (.+)$/gm)].map((match) => {
      if (match[1] === ' ') pending++;
      return match[2].trimEnd();
    });
  };
  const groups = parents.map((number) => {
    const parent = repository['p' + number];
    const children = list(parent.subIssues)
      .map((child) => {
        const blockers = list(child.blockedBy)
          .map((item) => {
            if (item.repository.nameWithOwner !== 'BradGroux/veritas-kanban')
              throw Error('Unexpected blocker repository');
            if (item.state !== 'CLOSED') pending++;
            return item.number;
          })
          .sort((a, b) => a - b);
        return { issue: child.number, blockers, criteria: checks(child) };
      })
      .sort((a, b) => a.issue - b.issue);
    return { issue: parent.number, checklist: checks(parent), children };
  });
  return { groups, pending };
}

export function reviewWorkstreams(source, repository) {
  const digest = createHash('sha256').update(source.replaceAll('\r\n', '\n')).digest('hex');
  if (digest !== '69b0e72dcd41062af474bc427d2e52597ae7b11cf1612ca38ebbd3c294001ac2')
    throw Error('Workstream inventory changed');
  const expected = JSON.parse(source);
  if (!repository)
    return expected.reduce(
      (sum, g) =>
        sum +
        g.checklist.length +
        g.children.reduce((total, c) => total + c.criteria.length + c.blockers.length, 0),
      0
    );
  const { groups, pending } = inventory(repository);
  for (const [i, group] of groups.entries()) {
    if (!isDeepStrictEqual(group, expected[i]))
      throw Error('Review changed checklist, membership or dependencies under #' + group.issue);
  }
  return pending;
}
