import { BadRequestException, Injectable, NotFoundException, OnModuleInit, UnsupportedMediaTypeException } from '@nestjs/common';
import { DbService } from '../../db/db.service';
import { AuditService } from '../../platform/audit/audit.service';
import { AuthUser } from '../../platform/auth/auth.types';
import { FilesService } from '../../platform/files/files.service';
import { PolicyService } from '../../platform/rbac/policy.service';

/**
 * INV-06: the survey plan of an estate is an image kept by the files service; plots are placed on it as markers (percent of width and height)
 * that take the colour of the plot's status.
 */
@Injectable()
export class LayoutService implements OnModuleInit {
  constructor(private db: DbService, private audit: AuditService, private files: FilesService, private policy: PolicyService) {}

  onModuleInit() {
    this.files.registerOwner('estate_layout', async (user) => this.policy.can(user, 'inventory', 'view'));
    this.files.registerOwner('estate_image', async (user) => this.policy.can(user, 'inventory', 'view'));
  }

  async get(estateId: string) {
    const e = await this.db.one(`SELECT id, name, layout_file_id, layout_name, layout_uploaded_at FROM estates WHERE id = $1`, [estateId]);
    if (!e) throw new NotFoundException('Estate not found');
    const markers = await this.db.rows(
      `SELECT p.id AS plot_id, p.plot_number, b.name AS block, p.status, p.map_x AS x, p.map_y AS y FROM plots p LEFT JOIN phases_blocks b ON b.id = p.block_id
        WHERE p.estate_id = $1 AND p.map_x IS NOT NULL AND p.map_y IS NOT NULL ORDER BY length(p.plot_number), p.plot_number`, [estateId]);
    const total = (await this.db.one<{ n: number }>(`SELECT count(*)::int AS n FROM plots WHERE estate_id = $1`, [estateId]))!.n;
    return {
      estate_id: estateId,
      file: e.layout_file_id ? { id: e.layout_file_id, name: e.layout_name, download_url: `/files/${e.layout_file_id}/download`, uploaded_at: e.layout_uploaded_at } : null,
      markers: markers.map((m: any) => ({ ...m, x: Number(m.x), y: Number(m.y) })), plots_total: total,
    };
  }

  /** Attaches an uploaded image (a `file:` reference from POST /files) as the estate's survey plan. */
  async setImage(estateId: string, ref: string, user: AuthUser) {
    const e = await this.db.one(`SELECT id, layout_file_id FROM estates WHERE id = $1 FOR UPDATE`, [estateId]);
    if (!e) throw new NotFoundException('Estate not found');
    const f = await this.files.attach(ref, 'estate_layout', estateId, user);
    if (!/^image\/(png|jpe?g|gif|webp)$/i.test(f.content_type)) throw new UnsupportedMediaTypeException('The survey plan must be an image (PNG, JPG, GIF or WebP)');
    await this.db.query(`UPDATE estates SET layout_file_id = $2, layout_name = $3, layout_uploaded_at = now(), layout_uploaded_by = $4 WHERE id = $1`, [estateId, f.id, f.name, user.id]);
    if (e.layout_file_id && e.layout_file_id !== f.id) await this.release(e.layout_file_id);
    await this.audit.record({ action: 'estate.layout_uploaded', entity: 'estate', entityId: estateId, meta: { file: f.name, replaced: !!e.layout_file_id } });
    return this.get(estateId);
  }

  async clear(estateId: string) {
    const e = await this.db.one(`SELECT id, layout_file_id FROM estates WHERE id = $1 FOR UPDATE`, [estateId]);
    if (!e) throw new NotFoundException('Estate not found');
    if (!e.layout_file_id) return this.get(estateId);
    await this.db.query(`UPDATE estates SET layout_file_id = NULL, layout_name = NULL, layout_uploaded_at = NULL WHERE id = $1`, [estateId]);
    await this.db.query(`UPDATE plots SET map_x = NULL, map_y = NULL WHERE estate_id = $1`, [estateId]);
    await this.release(e.layout_file_id);
    await this.audit.record({ action: 'estate.layout_removed', entity: 'estate', entityId: estateId });
    return this.get(estateId);
  }

  /** A photograph or flyer for the website gallery. Up to 12 per estate. */
  async addGalleryImage(estateId: string, ref: string, caption: string | undefined, user: AuthUser) {
    const e: any = await this.db.one(`SELECT id, gallery FROM estates WHERE id = $1 FOR UPDATE`, [estateId]);
    if (!e) throw new NotFoundException('Estate not found');
    if ((e.gallery ?? []).length >= 12) throw new BadRequestException('A gallery holds up to 12 pictures');
    const f = await this.files.attach(ref, 'estate_image', estateId, user);
    if (!/^image\/(png|jpe?g|gif|webp)$/i.test(f.content_type)) throw new UnsupportedMediaTypeException('Gallery pictures must be PNG, JPG, GIF or WebP');
    const gallery = [...(e.gallery ?? []), { file_id: f.id, name: f.name, caption: caption?.trim() || null }];
    await this.db.query(`UPDATE estates SET gallery = $2::jsonb WHERE id = $1`, [estateId, JSON.stringify(gallery)]);
    await this.audit.record({ action: 'estate.updated', entity: 'estate', entityId: estateId, meta: { gallery_added: f.name } });
    return { gallery };
  }

  async removeGalleryImage(estateId: string, fileId: string) {
    const e: any = await this.db.one(`SELECT id, gallery FROM estates WHERE id = $1 FOR UPDATE`, [estateId]);
    if (!e) throw new NotFoundException('Estate not found');
    const gallery = (e.gallery ?? []).filter((g: any) => g.file_id !== fileId);
    if (gallery.length === (e.gallery ?? []).length) throw new NotFoundException('That picture is not in the gallery');
    await this.db.query(`UPDATE estates SET gallery = $2::jsonb WHERE id = $1`, [estateId, JSON.stringify(gallery)]);
    await this.db.query(`UPDATE files SET owner_type = NULL, owner_id = NULL, attached_at = NULL WHERE id = $1 AND owner_type = 'estate_image'`, [fileId]);
    await this.audit.record({ action: 'estate.updated', entity: 'estate', entityId: estateId, meta: { gallery_removed: fileId } });
    return { gallery };
  }

  /** A replaced image is let go, and the files job removes it a day later. */
  private async release(fileId: string) {
    await this.db.query(`UPDATE files SET owner_type = NULL, owner_id = NULL, attached_at = NULL WHERE id = $1 AND owner_type = 'estate_layout'`, [fileId]);
  }

  /** Places a plot on the survey plan, or takes it off with null coordinates. */
  async place(plotId: string, x: number | null, y: number | null) {
    const p = await this.db.one(`SELECT p.id, p.plot_number, p.estate_id, e.layout_file_id FROM plots p JOIN estates e ON e.id = p.estate_id WHERE p.id = $1`, [plotId]);
    if (!p) throw new NotFoundException('Plot not found');
    if ((x === null) !== (y === null)) throw new BadRequestException('Give both x and y, or neither to remove the marker');
    if (x !== null && !p.layout_file_id) throw new BadRequestException('Upload the estate\'s survey plan before placing plots on it');
    await this.db.query(`UPDATE plots SET map_x = $2, map_y = $3 WHERE id = $1`, [plotId, x, y]);
    await this.audit.record({ action: x === null ? 'plot.unplaced' : 'plot.placed', entity: 'plot', entityId: plotId, after: { x, y } });
    return { plot_id: plotId, x, y };
  }
}
