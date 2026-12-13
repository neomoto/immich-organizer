import { Body, Controller, Get, Param, Post, Put, Query } from '@nestjs/common';
import { ApiExcludeController } from '@nestjs/swagger';
import { createZodDto } from 'nestjs-zod';
import z from 'zod';
import type { AuthDto } from 'src/dtos/auth.dto.js';
import type { UUIDParamDto } from 'src/validation.js';
import { Permission } from 'src/enum.js';
import { Auth, Authenticated } from 'src/middleware/auth.guard.js';
import { OrganizerService } from 'src/services/organizer.service.js';

class OrganizerBody extends createZodDto(z.record(z.string(), z.unknown())) {}

@ApiExcludeController()
@Controller('organizer')
export class OrganizerController {
  constructor(private service: OrganizerService) {}

  @Put('metadata/:id')
  @Authenticated({ permission: Permission.AssetUpdate })
  metadata(@Auth() auth: AuthDto, @Param() { id }: UUIDParamDto, @Body() body: OrganizerBody) {
    return this.service.metadata(auth, id, body as Parameters<OrganizerService['metadata']>[2]);
  }

  @Get('storage/:id')
  @Authenticated({ permission: Permission.AssetRead })
  storage(@Auth() auth: AuthDto, @Param() { id }: UUIDParamDto) {
    return this.service.storage(auth, id);
  }

  @Get('status')
  @Authenticated()
  status(@Auth() auth: AuthDto) {
    this.service.session(auth);
    return this.service.forward(auth.user.id, '/status');
  }

  @Post('connect')
  @Authenticated()
  connect(@Auth() auth: AuthDto) {
    return this.service.connect(auth);
  }

  @Put('settings')
  @Authenticated()
  settings(@Auth() auth: AuthDto, @Body() body: OrganizerBody) {
    this.service.session(auth);
    return this.service.forward(auth.user.id, '/settings', 'PUT', body);
  }

  @Post('runs')
  @Authenticated()
  run(@Auth() auth: AuthDto, @Body() body: OrganizerBody) {
    this.service.session(auth);
    return this.service.forward(auth.user.id, '/runs', 'POST', body);
  }

  @Post('manifest')
  @Authenticated()
  manifest(@Auth() auth: AuthDto, @Body() body: OrganizerBody) {
    this.service.session(auth);
    return this.service.forward(auth.user.id, '/manifest', 'POST', body);
  }

  /**
   * Additive family-library routes. The worker implementations land in the
   * later intelligence tasks; keeping the authenticated bridge here gives
   * those implementations one stable native entry point.
   */
  @Post('search')
  @Authenticated()
  search(@Auth() auth: AuthDto, @Body() body: OrganizerBody) {
    return this.service.search(auth, body);
  }

  @Get('suggestions')
  @Authenticated()
  suggestions(@Auth() auth: AuthDto, @Query() query: Record<string, string>) {
    this.service.session(auth);
    const params = new URLSearchParams();
    for (const key of ['cursor', 'limit', 'status', 'assetId', 'kind']) {
      if (typeof query[key] === 'string') {
        params.set(key, query[key]);
      }
    }
    return this.service.forward(auth.user.id, `/suggestions?${params}`);
  }

  @Get('suggestions/:id')
  @Authenticated()
  suggestion(@Auth() auth: AuthDto, @Param() { id }: UUIDParamDto) {
    this.service.session(auth);
    return this.service.forward(auth.user.id, `/suggestions/${id}`);
  }

  @Post('suggestions/:id/accept')
  @Authenticated()
  acceptSuggestion(@Auth() auth: AuthDto, @Param() { id }: UUIDParamDto, @Body() body: OrganizerBody) {
    this.service.session(auth);
    return this.service.forward(auth.user.id, `/suggestions/${id}/accept`, 'POST', body);
  }

  @Post('suggestions/:id/dismiss')
  @Authenticated()
  dismissSuggestion(@Auth() auth: AuthDto, @Param() { id }: UUIDParamDto, @Body() body: OrganizerBody) {
    this.service.session(auth);
    return this.service.forward(auth.user.id, `/suggestions/${id}/dismiss`, 'POST', body);
  }

  @Get('activity')
  @Authenticated()
  activity(@Auth() auth: AuthDto, @Query() query: Record<string, string>) {
    this.service.session(auth);
    const params = new URLSearchParams();
    for (const key of ['cursor', 'limit', 'kind', 'status']) {
      if (typeof query[key] === 'string') {
        params.set(key, query[key]);
      }
    }
    return this.service.forward(auth.user.id, `/activity?${params}`);
  }

  @Get('tasks/:id')
  @Authenticated()
  task(@Auth() auth: AuthDto, @Param() { id }: UUIDParamDto) {
    this.service.session(auth);
    return this.service.forward(auth.user.id, `/tasks/${id}`);
  }

  @Post('tasks')
  @Authenticated()
  createTask(@Auth() auth: AuthDto, @Body() body: OrganizerBody) {
    this.service.session(auth);
    return this.service.forward(auth.user.id, '/tasks', 'POST', body);
  }

  @Get('tasks/:id/assets')
  @Authenticated()
  taskAssets(@Auth() auth: AuthDto, @Param() { id }: UUIDParamDto, @Query() query: Record<string, string>) {
    this.service.session(auth);
    const params = new URLSearchParams();
    for (const key of ['cursor', 'limit', 'state']) {
      if (typeof query[key] === 'string') {
        params.set(key, query[key]);
      }
    }
    return this.service.forward(auth.user.id, `/tasks/${id}/assets?${params}`);
  }

  @Post('tasks/:id/pause')
  @Authenticated()
  pauseTask(@Auth() auth: AuthDto, @Param() { id }: UUIDParamDto) {
    this.service.session(auth);
    return this.service.forward(auth.user.id, `/tasks/${id}/pause`, 'POST', {});
  }

  @Post('tasks/:id/resume')
  @Authenticated()
  resumeTask(@Auth() auth: AuthDto, @Param() { id }: UUIDParamDto) {
    this.service.session(auth);
    return this.service.forward(auth.user.id, `/tasks/${id}/resume`, 'POST', {});
  }

  @Post('tasks/:id/retry')
  @Authenticated()
  retryTask(@Auth() auth: AuthDto, @Param() { id }: UUIDParamDto) {
    this.service.session(auth);
    return this.service.forward(auth.user.id, `/tasks/${id}/retry`, 'POST', {});
  }

  @Post('tasks/:id/stop')
  @Authenticated()
  stopTask(@Auth() auth: AuthDto, @Param() { id }: UUIDParamDto) {
    this.service.session(auth);
    return this.service.forward(auth.user.id, `/tasks/${id}/stop`, 'POST', {});
  }

  @Get('admin/provider')
  @Authenticated({ admin: true })
  adminProvider(@Auth() auth: AuthDto) {
    return this.service.adminForward(auth, '/admin/provider');
  }

  @Put('admin/provider')
  @Authenticated({ admin: true })
  updateAdminProvider(@Auth() auth: AuthDto, @Body() body: OrganizerBody) {
    return this.service.adminForward(auth, '/admin/provider', 'PUT', body);
  }

  @Post('admin/provider/test')
  @Authenticated({ admin: true })
  testAdminProvider(@Auth() auth: AuthDto, @Body() body: OrganizerBody) {
    return this.service.adminForward(auth, '/admin/provider/test', 'POST', body);
  }

  @Post('admin/provider/reset')
  @Authenticated({ admin: true })
  resetAdminProvider(@Auth() auth: AuthDto) {
    return this.service.adminForward(auth, '/admin/provider/reset', 'POST', {});
  }

  @Get('assets')
  @Authenticated()
  assets(@Auth() auth: AuthDto, @Query() query: Record<string, string>) {
    this.service.session(auth);
    const params = new URLSearchParams();
    for (const key of ['q', 'offset', 'status', 'category', 'datePrecision', 'locationPrecision']) {
      if (typeof query[key] === 'string') {
        params.set(key, query[key]);
      }
    }
    return this.service.forward(auth.user.id, `/assets?${params}`);
  }

  @Get('assets/:id')
  @Authenticated()
  asset(@Auth() auth: AuthDto, @Param() { id }: UUIDParamDto) {
    this.service.session(auth);
    return this.service.forward(auth.user.id, `/assets/${id}`);
  }

  @Put('assets/:id')
  @Authenticated()
  edit(@Auth() auth: AuthDto, @Param() { id }: UUIDParamDto, @Body() body: OrganizerBody) {
    this.service.session(auth);
    return this.service.forward(auth.user.id, `/assets/${id}`, 'PUT', body);
  }

  @Get('events')
  @Authenticated()
  events(@Auth() auth: AuthDto) {
    this.service.session(auth);
    return this.service.forward(auth.user.id, '/events');
  }

  @Get('history')
  @Authenticated()
  history(@Auth() auth: AuthDto, @Query('offset') offset = '0') {
    this.service.session(auth);
    return this.service.forward(auth.user.id, `/history?offset=${encodeURIComponent(offset)}`);
  }

  @Post('undo/:id')
  @Authenticated()
  undo(@Auth() auth: AuthDto, @Param() { id }: UUIDParamDto) {
    return this.service.undo(auth, id);
  }

  @Get('keeper/schedule')
  @Authenticated()
  keeperSchedule(@Auth() auth: AuthDto) {
    this.service.session(auth);
    return this.service.forward(auth.user.id, '/keeper/schedule');
  }

  @Put('keeper/schedule')
  @Authenticated()
  keeperSetSchedule(@Auth() auth: AuthDto, @Body() body: OrganizerBody) {
    this.service.session(auth);
    return this.service.forward(auth.user.id, '/keeper/schedule', 'PUT', body);
  }
}
