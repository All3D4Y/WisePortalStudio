import React, { useEffect, useMemo, useState } from 'react';
import { ChevronLeft, ChevronRight, ChevronsLeft, ChevronsRight } from 'lucide-react';

export const DEFAULT_PAGE_SIZE_OPTIONS = [25, 50, 100, 200, 500];

export interface TablePaginationProps {
  totalItems: number;
  page: number;
  pageSize: number;
  pageSizeOptions?: number[];
  unitLabel?: string;
  onPageChange: (nextPage: number) => void;
  onPageSizeChange: (nextSize: number) => void;
}

function buildPageNumbers(current: number, total: number): Array<number | 'ellipsis'> {
  if (total <= 7) {
    return Array.from({ length: total }, (_, i) => i + 1);
  }
  const pages: Array<number | 'ellipsis'> = [1];
  const start = Math.max(2, current - 2);
  const end = Math.min(total - 1, current + 2);
  if (start > 2) pages.push('ellipsis');
  for (let p = start; p <= end; p += 1) pages.push(p);
  if (end < total - 1) pages.push('ellipsis');
  pages.push(total);
  return pages;
}

export const TablePagination: React.FC<TablePaginationProps> = ({
  totalItems,
  page,
  pageSize,
  pageSizeOptions = DEFAULT_PAGE_SIZE_OPTIONS,
  unitLabel = '건',
  onPageChange,
  onPageSizeChange,
}) => {
  const totalPages = Math.max(1, Math.ceil(totalItems / pageSize));
  const safePage = Math.max(1, Math.min(page, totalPages));
  const [pageJump, setPageJump] = useState(String(safePage));

  useEffect(() => {
    setPageJump(String(safePage));
  }, [safePage]);

  const pageNumbers = useMemo(() => buildPageNumbers(safePage, totalPages), [safePage, totalPages]);

  if (totalItems <= 0) return null;

  const rangeStart = (safePage - 1) * pageSize + 1;
  const rangeEnd = Math.min(safePage * pageSize, totalItems);

  const goToPage = (nextPage: number) => {
    const clamped = Math.max(1, Math.min(totalPages, Math.floor(nextPage)));
    setPageJump(String(clamped));
    onPageChange(clamped);
  };

  return (
    <div
      style={{
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'space-between',
        flexWrap: 'wrap',
        gap: 8,
        flexShrink: 0,
      }}
    >
      <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
        <span className="mono" style={{ fontSize: 11.5, color: 'var(--muted)' }}>
          {rangeStart.toLocaleString()}–{rangeEnd.toLocaleString()} / {totalItems.toLocaleString()}
          {unitLabel}
        </span>
        <select
          aria-label="페이지당 행 수"
          className="studio-select mono"
          style={{ height: 28, fontSize: 11.5, padding: '0 8px' }}
          value={pageSize}
          onChange={(e) => {
            const nextSize = Number(e.target.value) || pageSize;
            onPageSizeChange(nextSize);
          }}
        >
          {pageSizeOptions.map((sz) => (
            <option key={sz} value={sz}>
              {sz}행씩
            </option>
          ))}
        </select>
      </div>

      {totalPages > 1 && (
        <div style={{ display: 'flex', alignItems: 'center', gap: 4, flexWrap: 'wrap' }}>
          <button
            type="button"
            className="studio-btn is-sm is-icon"
            style={{ width: 28, height: 28 }}
            disabled={safePage <= 1}
            onClick={() => goToPage(1)}
            title="첫 페이지"
            aria-label="첫 페이지"
          >
            <ChevronsLeft size={13} />
          </button>
          <button
            type="button"
            className="studio-btn is-sm is-icon"
            style={{ width: 28, height: 28 }}
            disabled={safePage <= 1}
            onClick={() => goToPage(safePage - 1)}
            title="이전 페이지"
            aria-label="이전 페이지"
          >
            <ChevronLeft size={13} />
          </button>

          {pageNumbers.map((item, idx) =>
            item === 'ellipsis' ? (
              <span
                key={`el-${idx}`}
                className="mono"
                style={{ padding: '0 4px', fontSize: 11.5, color: 'var(--muted)', userSelect: 'none' }}
              >
                …
              </span>
            ) : (
              <button
                key={item}
                type="button"
                className={`studio-btn is-sm mono ${item === safePage ? 'is-primary' : ''}`}
                style={{ minWidth: 28, height: 28, padding: '0 7px', fontSize: 11.5 }}
                onClick={() => goToPage(item)}
                aria-current={item === safePage ? 'page' : undefined}
              >
                {item}
              </button>
            )
          )}

          <button
            type="button"
            className="studio-btn is-sm is-icon"
            style={{ width: 28, height: 28 }}
            disabled={safePage >= totalPages}
            onClick={() => goToPage(safePage + 1)}
            title="다음 페이지"
            aria-label="다음 페이지"
          >
            <ChevronRight size={13} />
          </button>
          <button
            type="button"
            className="studio-btn is-sm is-icon"
            style={{ width: 28, height: 28 }}
            disabled={safePage >= totalPages}
            onClick={() => goToPage(totalPages)}
            title="마지막 페이지"
            aria-label="마지막 페이지"
          >
            <ChevronsRight size={13} />
          </button>

          <form
            onSubmit={(e) => {
              e.preventDefault();
              const parsed = Number.parseInt(pageJump, 10);
              if (Number.isFinite(parsed)) goToPage(parsed);
              else setPageJump(String(safePage));
            }}
            style={{ display: 'inline-flex', alignItems: 'center', gap: 4, marginLeft: 6 }}
          >
            <input
              type="number"
              aria-label="페이지 번호 이동"
              min={1}
              max={totalPages}
              className="studio-input mono"
              style={{ width: 52, height: 28, padding: '0 6px', fontSize: 11.5, textAlign: 'center' }}
              value={pageJump}
              onChange={(e) => setPageJump(e.target.value)}
            />
            <span className="mono" style={{ fontSize: 11.5, color: 'var(--muted)' }}>
              / {totalPages}
            </span>
            <button type="submit" className="studio-btn is-sm" style={{ height: 28, padding: '0 8px', fontSize: 11.5 }}>
              이동
            </button>
          </form>
        </div>
      )}
    </div>
  );
};
