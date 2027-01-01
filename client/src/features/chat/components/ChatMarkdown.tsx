import Markdown from 'react-markdown';

export function ChatMarkdown({ content }: { content: string }) {
  return (
    <div className="whitespace-normal [overflow-wrap:anywhere] [&_ul]:list-disc [&_ol]:list-decimal [&_ul]:pl-5 [&_ol]:pl-5 [&_pre]:overflow-auto [&_p+p]:mt-2 [&_h1]:font-black [&_h2]:font-bold [&_h3]:font-bold">
      <Markdown skipHtml disallowedElements={['img', 'a']} unwrapDisallowed>
        {content}
      </Markdown>
    </div>
  );
}
