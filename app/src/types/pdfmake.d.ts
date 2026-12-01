declare module 'pdfmake/build/pdfmake' {
  import type * as pdfMake from 'pdfmake'
  export default pdfMake
}

declare module 'pdfmake/build/vfs_fonts' {
  const vfs: Record<string, string>
  export default vfs
}
