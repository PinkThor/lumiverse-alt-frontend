import './lib/polyfills'
import { render } from 'preact'
import { App } from './app'
import './styles/base.css'
import './styles/app.css'
import './styles/prism.css'
import './styles/harness.css'

render(<App />, document.getElementById('app')!)
