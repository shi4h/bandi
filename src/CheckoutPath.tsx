/** 保留可复制的完整检出路径。将开头和末两段分开排版，窄屏优先辨别父目录与同名检出，路径不参与授权。 */
export function CheckoutPath({path}:{path:string}) {
  const index=path.lastIndexOf('\\',path.lastIndexOf('\\')-1)+1
  return <bdi className="checkoutLocation"><span>{path.slice(0,index)}</span><span>{path.slice(index)}</span></bdi>
}
