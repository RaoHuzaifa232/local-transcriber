import { Component, signal } from '@angular/core';
import type { Api, AppInfo } from '../../shared/api';

const api = () => (window as unknown as { api: Api }).api;

@Component({
  selector: 'app-root',
  templateUrl: './app.html',
})
export class App {
  protected readonly info = signal<AppInfo | null>(null);

  constructor() {
    void api().info().then((info) => this.info.set(info));
  }
}
