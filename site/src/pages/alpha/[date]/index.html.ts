import type { APIRoute, GetStaticPaths } from 'astro';
import { loadReports } from '../../../lib/reports';

// /alpha/2026-12-17/ — отчёт альфы как есть (свой стиль и шрифты внутри файла)
export const getStaticPaths: GetStaticPaths = () =>
    loadReports().map(r => ({ params: { date: r.date }, props: { html: r.html } }));

export const GET: APIRoute = ({ props }) =>
    new Response(props.html as string, { headers: { 'Content-Type': 'text/html; charset=utf-8' } });
