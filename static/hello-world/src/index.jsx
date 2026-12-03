import React from 'react';
import ReactDOM from 'react-dom';
import '@atlaskit/css-reset';
import './styles.css';
import { installTooltipSupport } from './tooltipSupport';
import App from './App';

installTooltipSupport();

ReactDOM.render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
  document.getElementById('root')
);
