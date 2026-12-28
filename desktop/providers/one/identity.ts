/*!
MIT License

Copyright (c) 2026 T3 Tools Inc.

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
*/
// 摘自 One 5408ca06 的 provider-core/server/{driver,instanceIdentity}，许可见同目录 LICENSE。
// 将工作区的品牌类型替换为本地结构类型，宿主只保留归属和已验证的业务能力。
type Identity={driverKind:string,instanceId:string}

/** 以驱动和实例共同限定会话归属，调用者还须校验班底的范围、授权和本次注册代次。 */
export function defaultProviderContinuationIdentity(input:Identity) {
  return {
    driverKind: input.driverKind,
    continuationKey: `${input.driverKind}:instance:${input.instanceId}`,
  };
}

/** 统一由宿主覆盖快照上的实例标识，驱动自行报告的名称不得改变路由。 */
export const withInstanceIdentity =
  (input: Identity & { continuationGroupKey: string }) =>
  <T extends object>(snapshot: T) => ({
    ...snapshot,
    instanceId: input.instanceId,
    driver: input.driverKind,
    continuation: { groupKey: input.continuationGroupKey },
  });
