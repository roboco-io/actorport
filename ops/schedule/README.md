# Scheduled delivery rehearsal

Use a disposable checkout with a bootstrapped AWS account, an explicit profile and the Seoul region. The stack creates one synthetic worker, a dispatcher, a time-limited rule, a table, logs and an alarm. Costs apply.

```sh
set -e
npm ci
npm run build
mkdir -p .actorport/dispatch
node -e 'require("fs").writeFileSync(".actorport/dispatch/config.json",JSON.stringify({name:"ActorPortTimer"+require("crypto").randomBytes(6).toString("hex"),end:Date.now()+900000}),{flag:"wx"})'
npx --no-install cdk deploy --app 'node ops/schedule/stack.cjs' --outputs-file .actorport/dispatch/out.json
node ops/schedule/prove.cjs
```

One timer is cancelled and another is submitted twice with the same command ID. The client only reads after submission. Expect one recipient version with value 7, three sender attempts and an empty pending list. Verify the generated stack name and remove the disposable stack even after failure. The tick schedule expires automatically, but stack resources remain until teardown.

```sh
npx --no-install cdk destroy --app 'node ops/schedule/stack.cjs'
```
